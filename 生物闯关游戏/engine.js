(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;
  const Renderer = BioApp.Renderer;
  const Speech = BioApp.Speech;
  const SRS = BioApp.SRS;

  const TYPE_LABELS = {
    choice: "单项选择",
    judge: "判断",
    match: "配对",
    classify: "归类",
    order: "排序",
    fill: "行内填空",
    table: "表格选择",
    steps: "分步推导",
    tag: "标签标注",
    find_error: "找错误"
  };

  const ROLE_LABELS = {
    learn: "学习题",
    remedy: "补救题",
    review: "复习题",
    final: "融合题"
  };

  function shuffle(items) {
    const copy = items.slice();
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const target = Math.floor(Math.random() * (index + 1));
      [copy[index], copy[target]] = [copy[target], copy[index]];
    }
    return copy;
  }

  function sameArray(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }

  function escapeCssValue(value) {
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function button(label, className, onClick) {
    const element = document.createElement("button");
    element.type = "button";
    element.className = className || "button";
    element.textContent = label;
    if (onClick) element.addEventListener("click", onClick);
    return element;
  }

  function markdownSpan(text, className) {
    const span = document.createElement("span");
    if (className) span.className = className;
    Renderer.renderInto(span, text);
    return span;
  }

  class Engine {
    constructor(options) {
      this.options = options || {};
      this.mount = this.options.mount;
      this.statusBar = this.options.statusBar;
      this.progressLabel = this.options.progressLabel;
      this.notify = this.options.notify || function () {};
      this.onProgress = this.options.onProgress || function () {};
      this.onSrsChange = this.options.onSrsChange || function () {};
      this.onExit = this.options.onExit || function () {};
      this.onFinished = this.options.onFinished || function () {};
      this.onAnswerResult = this.options.onAnswerResult || function () {};
      this.onPointRead = this.options.onPointRead || function () {};
      this.state = null;
      this.handleKeydown = this.handleKeydown.bind(this);
    }

    start(config) {
      const reviewQueue = Array.isArray(config && config.reviewQueue) ? config.reviewQueue : null;
      const material = config && (config.material || (reviewQueue && reviewQueue[0] && reviewQueue[0].material));
      if (!material || !material.data) throw new Error("没有可开始的学习资料。");
      this.stop(false);

      const mode = config.mode === "review" ? "review" : "learn";
      if (material.data.format === "bio-quest-v2"
        && mode === "learn"
        && !reviewQueue
        && !(config && config.finalOnly)) {
        this.startV2(config, material);
        return;
      }
      const tasks = reviewQueue
        ? this.buildReviewQueueTasks(reviewQueue)
        : this.buildTasks(material, mode, config);
      const pendingMap = new Map();
      const progress = material.progress || {};
      if (!reviewQueue) {
        (progress.pending || []).forEach((item) => {
          const normalized = typeof item === "string"
            ? this.pendingFromPointId(item)
            : item;
          if (normalized && normalized.pointId) pendingMap.set(normalized.pointId, normalized);
        });
      }

      this.state = {
        material,
        mode,
        finalOnly: Boolean(config && config.finalOnly),
        crossMaterialReview: Boolean(reviewQueue),
        reviewQueue,
        reviewContext: config.reviewContext || null,
        wrongBookMode: Boolean(config.wrongBookMode),
        reviewStats: {
          reviewed: 0,
          remembered: 0,
          reset: 0,
          good: 0,
          hard: 0,
          again: 0
        },
        tasks,
        taskIndex: -1,
        currentTask: null,
        passed: new Set(Array.isArray(progress.passed) ? progress.passed : []),
        pending: pendingMap,
        v1: V1Progress.normalize(progress.v1, progress.passed),
        startedPassedIds: new Set(Array.isArray(progress.passed) ? progress.passed : []),
        v1Completing: false,
        stats: {
          correct: 0,
          wrong: 0,
          skipped: 0,
          retried: 0,
          startedAt: Date.now()
        },
        phase: "idle",
        flipped: false,
        pointRun: null,
        currentQuestion: null,
        questionSpec: null,
        feedbackPrimary: null,
        hintShown: false,
        altShown: false,
        inlineSelectCounter: 0,
        attemptTracker: null,
        questionInstanceSeq: 0,
        currentQuestionInstance: 0,
        currentQuestionSettled: false,
        readPointIds: new Set()
      };

      const initialPending = Array.from(pendingMap.values());
      if (!reviewQueue && !this.state.finalOnly && initialPending.length && tasks.some((task) => task.kind === "final")) {
        const finalPosition = tasks.findIndex((task) => task.kind === "final");
        const inserts = initialPending.map((row) => this.makeRetryTask(row, row.lastKind || ""));
        tasks.splice(finalPosition, 0, ...inserts);
      }

      this.state.taskIndex = -1;
      if (!tasks.length) {
        this.showSummary();
        return;
      }
      document.addEventListener("keydown", this.handleKeydown);
      this.renderNextTask();
    }

    stop(emitExit) {
      Speech.stop();
      document.removeEventListener("keydown", this.handleKeydown);
      this.state = null;
      if (this.mount) this.mount.replaceChildren();
      if (this.statusBar) this.statusBar.replaceChildren();
      if (this.progressLabel) this.progressLabel.textContent = "";
      if (emitExit !== false) this.onExit();
    }

    startV2(config, material) {
      const points = BioApp.Data.flattenPoints(material.data);
      let startIndex = 0;
      if (config && config.startPointId) {
        const requested = points.findIndex((entry) => entry.point.id === config.startPointId);
        if (requested >= 0) startIndex = requested;
      } else if (material.progress && material.progress.v2 && material.progress.v2.currentPointId) {
        const saved = points.findIndex((entry) => entry.point.id === material.progress.v2.currentPointId);
        if (saved >= 0) startIndex = saved;
      }

      const tasks = points.slice(startIndex).map((entry, relativeIndex) => ({
        kind: "point",
        levelIndex: material.data.levels.indexOf(entry.level),
        pointIndex: points.indexOf(entry),
        level: entry.level,
        point: entry.point,
        retry: false,
        originalOrder: relativeIndex
      }));
      const progress = material.progress || {};
      const pendingMap = new Map();
      (progress.pending || []).forEach((item) => {
        const normalized = typeof item === "string"
          ? this.pendingFromPointIdWithMaterial(material, item)
          : item;
        if (normalized && normalized.pointId) pendingMap.set(normalized.pointId, normalized);
      });

      this.state = {
        material,
        mode: "learn",
        v2Mode: true,
        finalOnly: false,
        crossMaterialReview: false,
        reviewQueue: null,
        reviewContext: null,
        wrongBookMode: false,
        reviewStats: { reviewed: 0, remembered: 0, reset: 0, good: 0, hard: 0, again: 0 },
        tasks,
        taskIndex: -1,
        currentTask: null,
        passed: new Set(Array.isArray(progress.passed) ? progress.passed : []),
        pending: pendingMap,
        startedPassedIds: new Set(Array.isArray(progress.passed) ? progress.passed : []),
        stats: {
          correct: 0,
          wrong: 0,
          skipped: 0,
          retried: 0,
          startedAt: Date.now()
        },
        phase: "idle",
        v2: V2Progress.normalize(progress.v2),
        v2Run: null,
        v2Completing: false,
        currentQuestion: null,
        questionSpec: null,
        currentContext: null,
        feedbackPrimary: null,
        hintShown: false,
        altShown: false,
        inlineSelectCounter: 0,
        attemptTracker: null,
        questionInstanceSeq: 0,
        currentQuestionInstance: 0,
        currentQuestionSettled: false,
        readPointIds: new Set()
      };

      document.addEventListener("keydown", this.handleKeydown);
      this.renderNextV2Task();
    }

    pendingFromPointIdWithMaterial(material, pointId) {
      const entries = BioApp.Data.flattenPoints(material && material.data);
      const found = entries.find((entry) => entry.point.id === pointId);
      if (!found) return { pointId, name: pointId };
      return {
        pointId,
        levelId: found.level.id,
        levelIndex: material.data.levels.indexOf(found.level),
        name: found.point.name
      };
    }

    renderNextV2Task() {
      if (!this.state) return;
      this.state.taskIndex += 1;
      const task = this.state.tasks[this.state.taskIndex];
      if (!task) {
        this.showV2Summary();
        return;
      }
      if (!task.point || !task.level) {
        this.renderNextV2Task();
        return;
      }
      this.state.currentTask = task;
      this.state.attemptTracker = this.createAttemptTracker();
      this.state.v2Run = V2Progress.resume(this.state.v2, task.point);
      this.renderV2Step();
    }

    currentV2Step() {
      const task = this.state && this.state.currentTask;
      const run = this.state && this.state.v2Run;
      if (!task || !run) return null;
      return (task.point.lesson_steps || [])[run.stepIndex] || null;
    }

    syncV2RunToProgress() {
      if (!this.state || !this.state.currentTask || !this.state.v2Run) return;
      const pointId = this.state.currentTask.point.id;
      this.state.v2.currentPointId = pointId;
      this.state.v2.points[pointId] = {
        stepIndex: this.state.v2Run.stepIndex,
        checks: JSON.parse(JSON.stringify(this.state.v2Run.checks || {}))
      };
    }

    persistV2Progress(immediate) {
      if (!this.state || !this.state.material) return;
      this.syncV2RunToProgress();
      const material = this.state.material;
      material.progress = material.progress || {};
      material.progress.passed = Array.from(this.state.passed);
      material.progress.pending = Array.from(this.state.pending.values()).map((row) => ({
        pointId: row.pointId,
        levelId: row.levelId || "",
        levelIndex: row.levelIndex || 0,
        name: row.name || row.pointId,
        lastKind: row.lastKind || ""
      }));
      material.progress.v2 = V2Progress.normalize(this.state.v2);
      material.progress.lastMode = "learn";
      material.progress.lastOpenedAt = new Date().toISOString();
      this.onProgress(material, Boolean(immediate));
    }

    renderV2Step() {
      if (!this.state || !this.state.currentTask || !this.state.v2Run) return;
      Speech.stop();
      const task = this.state.currentTask;
      const point = task.point;
      const steps = point.lesson_steps || [];
      const stepIndex = this.state.v2Run.stepIndex;
      const step = steps[stepIndex];
      if (!step) {
        this.showV2Summary();
        return;
      }

      this.state.phase = "v2Step";
      this.state.hintShown = false;
      this.state.altShown = false;
      this.state.currentQuestion = null;
      this.state.questionSpec = null;
      this.state.currentContext = null;
      this.syncV2RunToProgress();
      this.persistV2Progress(true);

      if (step.kind === "check") {
        const check = this.state.v2Run.checks[step.question_id];
        const question = (point.questions || []).find((item) => item.id === step.question_id);
        if (!question) {
          this.mount.innerHTML = '<article class="session-card"><div class="inline-feedback error">练习引用不存在，请退出后重新导入资料。</div></article>';
          return;
        }
        if (check && check.status === "correct") {
          this.renderV2CompletedCheck(question, stepIndex, steps.length);
          return;
        }
        this.showV2Check(question, stepIndex, steps.length);
        return;
      }
      this.renderV2Teach(step, stepIndex, steps.length);
    }

    renderV2Teach(step, stepIndex, stepCount) {
      const task = this.state.currentTask;
      const point = task.point;
      const isLast = stepIndex === stepCount - 1;
      const ready = V2Progress.readyToComplete(point, this.state.v2Run);
      const nextStep = (point.lesson_steps || [])[stepIndex + 1] || null;
      const nextIsCheck = Boolean(nextStep && nextStep.kind === "check");
      const subtitle = isLast
        ? "这一小段读完了，确认后收下本知识点。"
        : (nextIsCheck
          ? "这一小段读完后，马上用一道题检查理解。"
          : "一次只读一小段，读完后继续下一小段。");
      const nextLabel = isLast
        ? "完成知识点"
        : (nextIsCheck ? "继续，检查理解" : "继续下一小段");
      this.mount.innerHTML = `
        <article class="session-card v2-lesson-card">
          <div class="session-topline">
            <div>
              <span class="pill accent">${Renderer.escapeHtml(task.level.title)}</span>
              <span class="pill">${Renderer.escapeHtml(task.level.type || "知识点")}</span>
            </div>
            <span class="pill v2-step-counter">第 ${stepIndex + 1} / ${stepCount} 步</span>
          </div>
          <h2 class="session-title">${Renderer.escapeHtml(point.name)}</h2>
          <p class="session-subtitle">${subtitle}</p>
          <div class="v2-step-progress" aria-hidden="true"><i style="width:${Math.round(((stepIndex + 1) / stepCount) * 100)}%"></i></div>
          <section id="v2StepContent" class="v2-step-content" aria-live="polite"></section>
          <div id="v2HintSlot"></div>
          <div id="v2AltSlot"></div>
          <div class="v2-lesson-nav">
            <button id="v2PreviousBtn" class="button button-ghost" type="button"${stepIndex === 0 ? " disabled" : ""}>上一步</button>
            <div class="v2-lesson-tools">
              <button id="v2SpeakBtn" class="button button-ghost compact" type="button">🔊 朗读本步</button>
              <button id="v2HintBtn" class="button button-ghost compact" type="button">提示</button>
              <button id="v2AltBtn" class="button button-ghost compact" type="button">换个讲法</button>
            </div>
            <button id="v2NextBtn" class="button button-primary" type="button"${isLast && !ready ? " disabled" : ""}>${nextLabel}</button>
          </div>
        </article>
      `;
      const content = this.mount.querySelector("#v2StepContent");
      const text = document.createElement("div");
      text.className = "v2-teach-text";
      Renderer.renderInto(text, step.text || "");
      content.appendChild(text);
      const imageSlot = document.createElement("div");
      imageSlot.className = "v2-teach-image";
      content.appendChild(imageSlot);
      Renderer.renderImage(imageSlot, step.image || "", this.state.material);
      const readStep = () => {
        const imageDescription = Renderer.imageDescription(this.state.material, step.image || "");
        return Speech.speak([
          step.text || "",
          imageDescription
        ].filter(Boolean).join("。"));
      };
      this.mount.querySelector("#v2SpeakBtn").addEventListener("click", readStep);
      this.mount.querySelector("#v2PreviousBtn").addEventListener("click", () => this.previousV2Step());
      this.mount.querySelector("#v2HintBtn").addEventListener("click", () => this.toggleHint());
      this.mount.querySelector("#v2AltBtn").addEventListener("click", () => this.toggleAltExplanation());
      this.mount.querySelector("#v2NextBtn").addEventListener("click", () => {
        if (isLast) this.completeV2Point();
        else this.advanceV2Step();
      });
      const firstTeachIndex = (point.lesson_steps || [])
        .findIndex((item) => item && item.kind === "teach");
      if (stepIndex === firstTeachIndex) {
        this.markPointRead(point, "v2", this.state.material);
      }
      if (Speech.isAutoRead()) readStep();
      this.updateStatus(point.name);
    }

    renderV2CompletedCheck(question, stepIndex, stepCount) {
      const task = this.state.currentTask;
      const point = task.point;
      const isLast = stepIndex === stepCount - 1;
      const ready = V2Progress.readyToComplete(point, this.state.v2Run);
      this.mount.innerHTML = `
        <article class="session-card v2-lesson-card">
          <div class="session-topline">
            <div>
              <span class="pill accent">${Renderer.escapeHtml(task.level.title)}</span>
              <span class="pill">检查已完成</span>
            </div>
            <span class="pill">第 ${stepIndex + 1} / ${stepCount} 步</span>
          </div>
          <h2 class="session-title">${Renderer.escapeHtml(point.name)}</h2>
          <div class="v2-step-progress" aria-hidden="true"><i style="width:${Math.round(((stepIndex + 1) / stepCount) * 100)}%"></i></div>
          <div class="v2-completed-check">
            <p class="feedback-title">这道题已完成</p>
            <div id="v2CompletedExplain"></div>
          </div>
          <div class="v2-lesson-nav">
            <button id="v2PreviousBtn" class="button button-ghost" type="button">上一步</button>
            <span class="v2-nav-spacer"></span>
            <button id="v2NextBtn" class="button button-primary" type="button"${isLast && !ready ? " disabled" : ""}>${isLast ? "完成知识点" : "继续"}</button>
          </div>
        </article>
      `;
      Renderer.renderInto(this.mount.querySelector("#v2CompletedExplain"), question.explain || "本题已答对。");
      this.mount.querySelector("#v2PreviousBtn").addEventListener("click", () => this.previousV2Step());
      this.mount.querySelector("#v2NextBtn").addEventListener("click", () => {
        if (isLast) this.completeV2Point();
        else this.advanceV2Step();
      });
      this.updateStatus(point.name);
    }

    showV2Check(question, stepIndex, stepCount) {
      const savedCheck = this.state.v2Run && this.state.v2Run.checks
        ? this.state.v2Run.checks[question.id]
        : null;
      if (savedCheck && savedCheck.hadWrong) {
        this.state.attemptTracker.hadWrong = true;
        this.state.attemptTracker.firstTryCorrect = false;
      }
      this.showQuestion(question, {
        point: this.state.currentTask.point,
        level: this.state.currentTask.level,
        material: this.state.material,
        contextLabel: `第 ${stepIndex + 1} / ${stepCount} 步 · 检查理解`,
        v2Check: true,
        v2QuestionId: question.id,
        v2StepIndex: stepIndex,
        v2StepCount: stepCount,
        onCorrect: () => this.advanceV2Step(),
        onWrong: () => {}
      });
      this.insertLessonRecap(
        this.previousTeachForStep(this.state.currentTask.point, stepIndex),
        "回看刚才的讲解"
      );
      const skip = this.mount.querySelector("#skipQuestionBtn");
      if (skip) skip.remove();
      if (stepIndex > 0) {
        const actions = this.mount.querySelector(".question-actions");
        const previous = button("上一步", "button button-ghost compact", () => this.previousV2Step());
        previous.id = "v2QuestionPreviousBtn";
        actions.insertBefore(previous, actions.firstChild);
      }
    }

    showV2Remedy(question) {
      this.showQuestion(question, {
        point: this.state.currentTask.point,
        level: this.state.currentTask.level,
        material: this.state.material,
        contextLabel: "本点补救练习",
        remedy: true,
        v2Remedy: true,
        onCorrect: () => this.returnToV2Check(),
        onWrong: () => {}
      });
      const skip = this.mount.querySelector("#skipQuestionBtn");
      if (skip) skip.remove();
    }

    returnToV2Check() {
      if (!this.state || !this.state.currentTask) return;
      this.renderV2Step();
    }

    advanceV2Step() {
      if (!this.state || !this.state.currentTask) return;
      const point = this.state.currentTask.point;
      const step = this.currentV2Step();
      if (step && step.kind === "check") {
        const check = this.state.v2Run.checks[step.question_id];
        if (!check || check.status !== "correct") {
          this.notify("先完成并答对当前练习，才能继续。", "info", 4000);
          return;
        }
      }
      const stepCount = (point.lesson_steps || []).length;
      if (this.state.v2Run.stepIndex >= stepCount - 1) {
        this.renderV2CompletionGate();
        return;
      }
      this.state.v2Run = V2Progress.advance(this.state.v2Run, stepCount);
      this.persistV2Progress(true);
      this.renderV2Step();
    }

    renderV2CompletionGate() {
      if (!this.state || !this.state.currentTask) return;
      const task = this.state.currentTask;
      const point = task.point;
      const ready = V2Progress.readyToComplete(point, this.state.v2Run);
      this.mount.innerHTML = `
        <article class="session-card v2-lesson-card">
          <div class="session-topline">
            <span class="pill accent">${Renderer.escapeHtml(task.level.title)}</span>
            <span class="pill">路线已完成</span>
          </div>
          <h2 class="session-title">${Renderer.escapeHtml(point.name)}</h2>
          <p class="session-subtitle">练习已经完成。确认后才会记录本知识点的掌握状态和下一次复习安排。</p>
          <div class="v2-completion-gate">
            <strong>可以收下这个知识点了</strong>
            <p>${ready ? "所有检查题均已答对。" : "还有未完成的检查题，请返回补齐。"}</p>
          </div>
          <div class="v2-lesson-nav">
            <button id="v2PreviousBtn" class="button button-ghost" type="button">上一步</button>
            <span class="v2-nav-spacer"></span>
            <button id="v2CompleteBtn" class="button button-primary" type="button"${ready ? "" : " disabled"}>完成知识点</button>
          </div>
        </article>
      `;
      this.mount.querySelector("#v2PreviousBtn").addEventListener("click", () => this.previousV2Step());
      this.mount.querySelector("#v2CompleteBtn").addEventListener("click", () => this.completeV2Point());
      this.updateStatus(point.name);
    }

    previousV2Step() {
      if (!this.state || !this.state.v2Run) return;
      this.state.v2Run = V2Progress.previous(this.state.v2Run);
      this.persistV2Progress(true);
      this.renderV2Step();
    }

    async completeV2Point() {
      if (!this.state || !this.state.currentTask || this.state.v2Completing) return;
      const task = this.state.currentTask;
      const point = task.point;
      if (!V2Progress.readyToComplete(point, this.state.v2Run)) {
        this.notify("本知识点还有未完成的练习。", "info", 4000);
        return;
      }
      this.state.v2Completing = true;
      const completion = V2Progress.claimCompletion(this.state.v2, point.id);
      this.state.v2 = completion.progress;
      this.persistV2Progress(true);
      try {
        if (completion.claimed) {
          const attempt = this.state.attemptTracker || this.createAttemptTracker();
          await SRS.rate({
            materialId: this.state.material.id,
            pointId: point.id,
            rating: SRS.ratingFor(attempt),
            kind: attempt.lastKind,
            questionId: attempt.lastQuestionId,
            mode: "learn",
            hadWrong: attempt.hadWrong,
            firstTryCorrect: attempt.firstTryCorrect,
            usedHint: attempt.usedHint,
            usedAlt: attempt.usedAlt,
            remedyPassed: attempt.remedyPassed,
            skipped: false,
            wrongBookMode: false
          });
          this.onSrsChange();
        }
        this.state.passed.add(point.id);
        this.state.pending.delete(point.id);
        this.persistV2Progress(true);
      } catch (error) {
        console.error("SRS 写入失败", error);
        this.state.v2.srsRecorded = this.state.v2.srsRecorded.filter((id) => id !== point.id);
        this.persistV2Progress(true);
        this.notify(`知识点已完成，但复习排期保存失败：${error.message}`, "error", 6000);
      } finally {
        this.state.v2Completing = false;
      }
      this.state.phase = "transition";
      this.renderNextV2Task();
    }

    toggleV2StudyDetail(kind) {
      const slotId = kind === "hint" ? "#v2HintSlot" : "#v2AltSlot";
      const shownKey = kind === "hint" ? "hintShown" : "altShown";
      const slot = this.mount && this.mount.querySelector(slotId);
      if (!slot) return;
      if (this.state[shownKey]) {
        slot.replaceChildren();
        this.state[shownKey] = false;
        return;
      }
      const point = this.state.currentTask.point;
      const panel = document.createElement("div");
      panel.className = kind === "hint" ? "hint-panel" : "alt-panel";
      const body = document.createElement("div");
      body.className = "feedback-body";
      Renderer.renderInto(
        body,
        kind === "hint"
          ? (point.hint || "这份资料暂时没有提供提示。")
          : (point.alt_explanation || "暂时没有备用讲解。")
      );
      panel.appendChild(body);
      slot.replaceChildren(panel);
      this.state[shownKey] = true;
      if (this.state.attemptTracker) {
        if (kind === "hint") this.state.attemptTracker.usedHint = true;
        else this.state.attemptTracker.usedAlt = true;
      }
    }

    showV2Summary() {
      if (!this.state || !this.mount) return;
      document.removeEventListener("keydown", this.handleKeydown);
      this.state.phase = "summary";
      this.persistV2Progress(true);
      const elapsed = Math.max(1, Math.round((Date.now() - this.state.stats.startedAt) / 60000));
      this.mount.innerHTML = `
        <article class="summary-card">
          <div class="summary-card-header">
            <p class="eyebrow">LESSON COMPLETE</p>
            <h2>本次分步学习完成</h2>
            <p class="session-subtitle">最终融合挑战与本轮复习保持独立，可从课程地图单独进入。</p>
          </div>
          <div class="result-metrics">
            <div><strong>${this.state.stats.correct}</strong><span>答对题次</span></div>
            <div><strong>${this.state.stats.wrong}</strong><span>答错题次</span></div>
            <div><strong>${elapsed}</strong><span>学习分钟</span></div>
          </div>
          <section id="v2SummaryGameRewards" class="summary-game-rewards" aria-label="本次养成收获"></section>
          <div id="v2SummaryMarkdown"></div>
          <div class="summary-actions">
            <button id="v2SummaryContinueBtn" class="button button-primary" type="button">返回课程地图</button>
          </div>
        </article>
      `;
      Renderer.renderInto(
        this.mount.querySelector("#v2SummaryMarkdown"),
        this.state.material.data.summary_md || "本轮分步学习已完成。"
      );
      this.mount.querySelector("#v2SummaryContinueBtn").addEventListener("click", () => {
        this.onFinished(this.state.material);
      });
      if (this.progressLabel) this.progressLabel.textContent = "分步学习完成";
      if (this.statusBar) {
        this.statusBar.replaceChildren();
        const text = document.createElement("span");
        text.textContent = `已通过 ${this.state.passed.size} 个知识点 │ 本轮答对 ${this.state.stats.correct} 题`;
        this.statusBar.appendChild(text);
      }
    }

    buildTasks(material, mode, config) {
      const points = BioApp.Data.flattenPoints(material.data);
      let startIndex = 0;
      if (config && config.startPointId) {
        const found = points.findIndex((entry) => entry.point.id === config.startPointId);
        if (found >= 0) startIndex = found;
      }

      const tasks = [];
      if (!config || !config.finalOnly) {
        points.slice(startIndex).forEach((entry, relativeIndex) => {
          const pointIndex = points.indexOf(entry);
          const levelIndex = material.data.levels.indexOf(entry.level);
          tasks.push({
            kind: "point",
            levelIndex,
            pointIndex,
            level: entry.level,
            point: entry.point,
            retry: false,
            originalOrder: relativeIndex
          });
        });
      }

      if (!config || config.includeFinal !== false) {
        (material.data.final || []).forEach((question, questionIndex) => {
          tasks.push({
            kind: "final",
            questionIndex,
            question,
            levelIndex: material.data.levels.length,
            retry: false
          });
        });
      }
      return tasks;
    }

    buildReviewQueueTasks(reviewQueue) {
      return reviewQueue.map((entry) => ({
        kind: "point",
        material: entry.material,
        level: entry.level,
        levelIndex: entry.levelIndex || 0,
        point: entry.point,
        pointIndex: entry.pointIndex || 0,
        retry: false,
        review: true,
        record: entry.record || null
      }));
    }

    pendingFromPointId(pointId) {
      if (!this.state || !this.state.material) return null;
      const entries = BioApp.Data.flattenPoints(this.state.material.data);
      const found = entries.find((entry) => entry.point.id === pointId);
      if (!found) return { pointId, name: pointId };
      return {
        pointId,
        levelId: found.level.id,
        levelIndex: this.state.material.data.levels.indexOf(found.level),
        pointIndex: this.state.material.data.levels
          .slice(0, this.state.material.data.levels.indexOf(found.level))
          .reduce((sum, level) => sum + level.points.length, 0) + found.level.points.indexOf(found.point),
        name: found.point.name
      };
    }

    findPointById(pointId) {
      if (!this.state || !this.state.material) return null;
      const entries = BioApp.Data.flattenPoints(this.state.material.data);
      return entries.find((entry) => entry.point.id === pointId) || null;
    }

    makeRetryTask(row, failedKind) {
      const found = this.findPointById(row.pointId);
      const level = found ? found.level : null;
      const point = found ? found.point : null;
      return {
        kind: "point",
        levelIndex: level ? this.state.material.data.levels.indexOf(level) : Math.max(0, Number(row.levelIndex) || 0),
        level,
        point,
        retry: true,
        failedKind: failedKind || row.lastKind || "",
        pendingRow: row
      };
    }

    renderNextTask() {
      if (!this.state) return;
      this.state.taskIndex += 1;
      const task = this.state.tasks[this.state.taskIndex];
      if (!task) {
        this.showSummary();
        return;
      }
      this.state.currentTask = task;
      if (task.kind === "final") {
        this.showFinalQuestion(task);
        return;
      }
      if (!task.point || !task.level) {
        this.renderNextTask();
        return;
      }
      if (task.review || this.state.mode === "review") {
        this.showReviewQuestion(task);
      } else if (task.retry) {
        this.showRetryQuestion(task);
      } else {
        this.showCard(task);
      }
    }

    levelLabel(task) {
      const material = task && task.material || this.state.material;
      const total = material.data.levels.length;
      if (task.kind === "final") return `最终关/共${total}关`;
      const label = `第${task.levelIndex + 1}关/共${total}关`;
      return this.state.crossMaterialReview ? `${material.title} · ${label}` : label;
    }

    updateStatus(pointName) {
      if (!this.state) return;
      const task = this.state.currentTask;
      const pendingNames = Array.from(this.state.pending.values())
        .map((row) => row.name || row.pointId)
        .filter(Boolean);
      const currentName = pointName || (task && task.point && task.point.name) || (task && task.kind === "final" ? "融合挑战" : "准备中");
      if (this.progressLabel) {
        this.progressLabel.textContent = task ? `${this.levelLabel(task)} · ${currentName}` : "准备开始";
      }
      if (!this.statusBar) return;
      this.statusBar.replaceChildren();

      const pieces = [
        this.levelLabel(task || { kind: "point", levelIndex: 0 }),
        `当前知识点：${currentName}`,
        this.state.crossMaterialReview || this.state.mode === "review"
          ? `已复习 ${this.state.reviewStats.reviewed} 个`
          : `已过 ${this.state.passed.size} 个`,
        this.state.crossMaterialReview || this.state.mode === "review"
          ? `记住 ${this.state.reviewStats.remembered} 个 · 重置 ${this.state.reviewStats.reset} 个`
          : `待回炉：${pendingNames.length ? pendingNames.join("、") : "无"}`
      ];
      pieces.forEach((piece, index) => {
        if (index > 0) {
          const separator = document.createElement("span");
          separator.className = "status-separator";
          separator.textContent = "│";
          this.statusBar.appendChild(separator);
        }
        const item = document.createElement("span");
        item.textContent = piece;
        if (index === 3) item.className = "pending-list";
        this.statusBar.appendChild(item);
      });
    }

    markPointRead(point, source, material) {
      if (!this.state || !point || !point.id) return;
      const pointId = point.id;
      if (!this.state.readPointIds) this.state.readPointIds = new Set();
      if (this.state.readPointIds.has(pointId)) return;
      this.state.readPointIds.add(pointId);
      const activeMaterial = material || this.state.material || {};
      const event = {
        materialId: activeMaterial.id || "",
        pointId,
        mode: "learn",
        source
      };
      try {
        this.onPointRead(event);
      } catch (error) {
        console.warn("阅读记录回调失败，学习流程继续。", error);
      }
    }

    showCard(task) {
      const { point, level } = task;
      Speech.stop();
      if (!this.state.v1) {
        this.state.v1 = V1Progress.normalize(null, Array.from(this.state.passed));
      }
      const saved = V1Progress.resume(this.state.v1, point.id);
      const canResume = saved
        && saved.stage !== "card"
        && !this.state.startedPassedIds.has(point.id);
      if (canResume) {
        const questions = this.mainQuestionsFor(point);
        this.state.attemptTracker = this.createAttemptTrackerFrom(saved.attempt);
        this.state.pointRun = {
          task,
          questions,
          index: Math.min(saved.questionIndex, questions.length),
          failedKind: saved.failedKind || "",
          remedyIndex: saved.remedyIndex || 0,
          remedies: this.remedyQuestionsFor(point)
        };
        if (saved.stage === "remedy") {
          this.showRemedyQuestion();
        } else {
          this.showNormalQuestion();
        }
        return;
      }
      this.state.attemptTracker = this.createAttemptTracker();
      this.state.v1.currentPointId = point.id;
      this.syncV1Point({
        stage: "card",
        questionIndex: 0,
        remedyIndex: 0,
        failedKind: "",
        attempt: this.state.attemptTracker
      });
      this.persistProgress(true);
      this.state.phase = "card";
      this.state.flipped = false;
      this.state.pointRun = null;
      this.mount.innerHTML = `
        <article class="session-card">
          <div class="session-topline">
            <div>
              <span class="pill accent">${Renderer.escapeHtml(level.title)}</span>
              <span class="pill">${Renderer.escapeHtml(level.type || "知识点")}</span>
            </div>
            <div class="session-topline-actions">
              <span class="pill">点击卡片 · Space</span>
              <button id="cardSpeakBtn" class="button button-ghost compact" type="button">🔊 朗读本面</button>
            </div>
          </div>
          <h2 class="session-title">${Renderer.escapeHtml(point.name)}</h2>
          <p class="session-subtitle">先看正面想一想；翻面读完讲解，就立即回答第一道检查题。</p>
          <div class="flip-stage">
            <div class="flip-card" id="flipCard" tabindex="0" role="button" aria-label="翻转知识卡">
              <div class="flip-face flip-front">
                <span class="flip-label">FRONT · 先想一想</span>
                <div id="cardFront" class="flip-hook"></div>
                <span class="flip-hint"><kbd>Space</kbd> 翻到背面</span>
              </div>
              <div class="flip-face flip-back">
                <span class="flip-label">BACK · 核对理解</span>
                <div id="cardBack"></div>
                <div id="cardImage"></div>
                <span class="flip-hint"><kbd>Enter</kbd> 开始做题 · 再次点击卡片</span>
              </div>
            </div>
          </div>
          <div id="cardHintSlot"></div>
          <div class="session-actions centered">
            <button id="cardFlipBtn" class="button button-secondary" type="button">翻到背面</button>
            <button id="cardStartBtn" class="button button-primary" type="button">读完，回答第 1 题</button>
          </div>
        </article>
      `;

      Renderer.renderInto(this.mount.querySelector("#cardFront"), point.card.front);
      Renderer.renderInto(this.mount.querySelector("#cardBack"), point.card.back);
      Renderer.renderImage(
        this.mount.querySelector("#cardImage"),
        point.card.image,
        task.material || this.state.material
      );

      const card = this.mount.querySelector("#flipCard");
      const flipButton = this.mount.querySelector("#cardFlipBtn");
      const startButton = this.mount.querySelector("#cardStartBtn");
      const speakButton = this.mount.querySelector("#cardSpeakBtn");
      startButton.disabled = true;

      const readCardSide = () => Speech.speak(this.state.flipped ? point.card.back : point.card.front);
      const flip = () => {
        if (this.state.flipped) {
          this.startPointQuestions();
          return;
        }
        this.state.flipped = true;
        card.classList.add("is-flipped");
        flipButton.textContent = "再次翻面";
        startButton.disabled = false;
        card.focus();
        this.markPointRead(point, "v1", task.material || this.state.material);
        if (Speech.isAutoRead()) readCardSide();
      };

      card.addEventListener("click", (event) => {
        if (!this.state.flipped) {
          flip();
          return;
        }
        if (event.target.closest("button, a, select, input, textarea")) return;
        this.startPointQuestions();
      });
      flipButton.addEventListener("click", () => {
        if (!this.state.flipped) {
          flip();
        } else {
          this.state.flipped = false;
          card.classList.remove("is-flipped");
          flipButton.textContent = "翻到背面";
          startButton.disabled = true;
          Speech.stop();
          if (Speech.isAutoRead()) readCardSide();
        }
      });
      speakButton.addEventListener("click", readCardSide);
      startButton.addEventListener("click", () => this.startPointQuestions());
      if (Speech.isAutoRead()) readCardSide();
      this.updateStatus(point.name);
    }

    async showReviewQuestion(task) {
      if (!this.state || this.state.phase === "summary") return;
      const material = task.material || this.state.material;
      const record = task.record || await SRS.get(material.id, task.point.id);
      const question = SRS.chooseReviewQuestion(
        task.point,
        (record && record.lastKind) || task.failedKind || "",
        record && record.lastQuestionId
      );
      if (!question) {
        this.nextTask();
        return;
      }
      this.state.attemptTracker = this.createAttemptTracker();
      const alternatives = (task.point.questions || []).filter((item) => item.id !== question.id);
      const remedyPool = alternatives.filter((item) => item.role === "remedy");
      const fallback = SRS.chooseReviewQuestion(task.point, question.kind, question.id);
      const remedy = remedyPool.length
        ? remedyPool[Math.floor(Math.random() * remedyPool.length)]
        : (fallback && fallback.id !== question.id ? fallback : (alternatives[0] || question));
      this.state.pointRun = {
        task,
        review: true,
        mainQuestion: question,
        remedy,
        record
      };

      this.showQuestion(question, {
        point: task.point,
        level: task.level,
        material,
        contextLabel: "到期复习",
        reviewPoint: true,
        onCorrect: async () => {
          await this.finalizeReviewPoint(task, SRS.ratingFor(this.state.attemptTracker));
          this.nextTask();
        },
        onWrong: async () => {
          if (this.state.pointRun && this.state.pointRun.remedy) {
            this.showReviewRemedy();
          } else {
            await this.finalizeReviewPoint(task, "Again");
            this.nextTask();
          }
        }
      });
    }

    showReviewRemedy() {
      const run = this.state.pointRun;
      if (!run || !run.remedy) return;
      const task = run.task;
      const material = task.material || this.state.material;
      this.showQuestion(run.remedy, {
        point: task.point,
        level: task.level,
        material,
        contextLabel: "复习补救",
        remedy: true,
        reviewPoint: true,
        onCorrect: async () => {
          this.state.attemptTracker.remedyPassed = true;
          await this.finalizeReviewPoint(task, "Hard");
          this.nextTask();
        },
        onWrong: async () => {
          this.state.attemptTracker.remedyWrong = true;
          await this.finalizeReviewPoint(task, "Again");
          this.nextTask();
        }
      });
    }

    async finalizeReviewPoint(task, rating) {
      if (!this.state) return;
      const attempt = this.state.attemptTracker || this.createAttemptTracker();
      const material = task.material || this.state.material;
      try {
        await SRS.rate({
          materialId: material.id,
          pointId: task.point.id,
          rating,
          kind: attempt.lastKind,
          questionId: attempt.lastQuestionId,
          mode: "review",
          hadWrong: attempt.hadWrong,
          firstTryCorrect: attempt.firstTryCorrect,
          usedHint: attempt.usedHint,
          usedAlt: attempt.usedAlt,
          remedyPassed: attempt.remedyPassed,
          skipped: attempt.skipped,
          wrongBookMode: this.state.wrongBookMode
        });
        if (rating === "Good") this.state.reviewStats.good += 1;
        else if (rating === "Hard") this.state.reviewStats.hard += 1;
        else this.state.reviewStats.again += 1;
        this.state.reviewStats.reviewed += 1;
        if (rating === "Again") this.state.reviewStats.reset += 1;
        else this.state.reviewStats.remembered += 1;
        this.onSrsChange();
      } catch (error) {
        console.error("SRS 写入失败", error);
        this.notify(`复习排期保存失败：${error.message}`, "error", 6000);
      }
    }

    async finalizeLearningPoint(task, rating) {
      if (!this.state || !task || !task.point) return;
      const attempt = this.state.attemptTracker || this.createAttemptTracker();
      const material = task.material || this.state.material;
      try {
        await SRS.rate({
          materialId: material.id,
          pointId: task.point.id,
          rating,
          kind: attempt.lastKind,
          questionId: attempt.lastQuestionId,
          mode: this.state.mode,
          hadWrong: attempt.hadWrong,
          firstTryCorrect: attempt.firstTryCorrect,
          usedHint: attempt.usedHint,
          usedAlt: attempt.usedAlt,
          remedyPassed: attempt.remedyPassed,
          skipped: attempt.skipped,
          wrongBookMode: this.state.wrongBookMode
        });
        this.onSrsChange();
      } catch (error) {
        console.error("SRS 写入失败", error);
        this.notify(`复习排期保存失败：${error.message}`, "error", 6000);
      }
    }

    async rateRelatedPointsAgain(question) {
      if (!this.state || !question) return;
      const material = this.state.material;
      await Promise.all((question.related || []).map(async (pointId) => {
        const found = this.findPointById(pointId);
        if (!found) return;
        await SRS.rate({
          materialId: material.id,
          pointId,
          rating: "Again",
          kind: question.kind,
          mode: this.state.mode,
          hadWrong: true,
          skipped: true
        });
      }));
      this.onSrsChange();
    }

    mainQuestionsFor(point) {
      const preferRoles = this.state.mode === "review" ? ["review", "learn"] : ["learn"];
      let questions = point.questions.filter((question) => preferRoles.includes(question.role));
      if (!questions.length) {
        questions = point.questions.filter((question) => question.role !== "remedy" && question.role !== "final");
      }
      return questions.length ? questions : point.questions.slice(0, 1);
    }

    remedyQuestionsFor(point) {
      return point.questions.filter((question) => question.role === "remedy");
    }

    startPointQuestions() {
      if (!this.state || this.state.phase !== "card") return;
      if (!this.state.flipped) {
        if (this.mount) this.mount.querySelector("#flipCard").click();
        return;
      }
      const task = this.state.currentTask;
      this.state.pointRun = {
        task,
        questions: this.mainQuestionsFor(task.point),
        index: 0,
        failedKind: "",
        remedyIndex: 0,
        remedies: this.remedyQuestionsFor(task.point)
      };
      Speech.stop();
      this.showNormalQuestion();
    }

    async showNormalQuestion() {
      const run = this.state.pointRun;
      if (!run) return;
      if (run.index >= run.questions.length) {
        await this.completeV1Point(run.task);
        return;
      }
      const question = run.questions[run.index];
      this.syncV1Point({
        stage: "question",
        questionIndex: run.index,
        remedyIndex: run.remedyIndex,
        failedKind: run.failedKind,
        attempt: this.state.attemptTracker
      });
      this.persistProgress(true);
      this.showQuestion(question, {
        point: run.task.point,
        level: run.task.level,
        contextLabel: `读完讲解 · 第 ${run.index + 1} / ${run.questions.length} 题`,
        v1Point: true,
        v1QuestionIndex: run.index,
        v1QuestionCount: run.questions.length,
        onCorrect: () => {
          run.index += 1;
          this.showNormalQuestion();
        },
        onWrong: async () => {
          run.failedKind = question.kind;
          if (run.remedies.length) {
            this.showRemedyQuestion();
          } else {
            await this.finalizeLearningPoint(run.task, "Again");
            this.markPending(run.task, question.kind);
            this.nextTask();
          }
        }
      });
      this.insertLessonRecap(run.task.point.card && run.task.point.card.back, "回看刚才的讲解");
    }

    showRemedyQuestion() {
      const run = this.state.pointRun;
      if (!run) return;
      const question = run.remedies[run.remedyIndex];
      if (!question) {
        this.markPending(run.task, run.failedKind);
        this.nextTask();
        return;
      }
      this.syncV1Point({
        stage: "remedy",
        questionIndex: run.index,
        remedyIndex: run.remedyIndex,
        failedKind: run.failedKind,
        attempt: this.state.attemptTracker
      });
      this.persistProgress(true);
      this.showQuestion(question, {
        point: run.task.point,
        level: run.task.level,
        material: run.task.material || this.state.material,
        contextLabel: "补救",
        remedy: true,
        onCorrect: () => {
          run.index += 1;
          this.showNormalQuestion();
        },
        onWrong: async () => {
          await this.finalizeLearningPoint(run.task, "Again");
          this.markPending(run.task, question.kind || run.failedKind);
          this.nextTask();
        }
      });
      this.insertLessonRecap(run.task.point.card && run.task.point.card.back, "补救时回看讲解");
    }

    retryQuestionFor(point, failedKind) {
      const all = point.questions || [];
      const preferRoles = ["review", "remedy", "learn"];
      const roleFiltered = all.filter((question) => preferRoles.includes(question.role));
      const candidates = roleFiltered.length ? roleFiltered : all;
      const differentKind = candidates.filter((question) => question.kind !== failedKind);
      const pool = differentKind.length ? differentKind : candidates;
      return pool.length ? shuffle(pool)[0] : all[0];
    }

    showRetryQuestion(task) {
      const question = this.retryQuestionFor(task.point, task.failedKind);
      if (!question) {
        this.nextTask();
        return;
      }
      this.state.attemptTracker = this.createAttemptTracker();
      this.state.stats.retried += 1;
      this.showQuestion(question, {
        point: task.point,
        level: task.level,
        material: task.material || this.state.material,
        contextLabel: "会话回炉",
        retry: true,
        onCorrect: async () => {
          await this.finalizeLearningPoint(task, SRS.ratingFor(this.state.attemptTracker));
          this.markPassed(task);
          this.nextTask();
        },
        onWrong: async () => {
          await this.finalizeLearningPoint(task, "Again");
          this.markPending(task, question.kind);
          this.nextTask();
        }
      });
    }

    showFinalQuestion(task) {
      const question = task.question;
      this.state.attemptTracker = this.createAttemptTracker();
      this.state.pointRun = null;
      this.showQuestion(question, {
        point: { name: "融合挑战", hint: "先找出题目涉及的每个知识点，再逐项判断。", alt_explanation: "把融合题拆成几个熟悉的小问题，分别确认条件、过程和结论。" },
        level: { title: `最终关第 ${task.questionIndex + 1} 题`, type: "融合" },
        material: this.state.material,
        contextLabel: `${task.questionIndex + 1} / ${this.state.material.data.final.length}`,
        final: true,
        onCorrect: () => this.nextTask(),
        onWrong: async () => {
          (question.related || []).forEach((pointId) => {
            const found = this.findPointById(pointId);
            const row = found ? {
              pointId,
              levelId: found.level.id,
              levelIndex: this.state.material.data.levels.indexOf(found.level),
              name: found.point.name,
              lastKind: question.kind
            } : this.pendingFromPointId(pointId);
            if (row) {
              this.state.pending.set(row.pointId, row);
              this.scheduleRetry(row, question.kind);
            }
          });
          await Promise.all((question.related || []).map(async (pointId) => {
            const found = this.findPointById(pointId);
            if (!found) return;
            await SRS.rate({
              materialId: this.state.material.id,
              pointId,
              rating: "Again",
              kind: question.kind,
              mode: this.state.mode,
              hadWrong: true
            });
          }));
          this.onSrsChange();
          this.persistProgress();
          this.nextTask();
        }
      });
    }

    nextTask() {
      this.state.phase = "transition";
      this.state.currentQuestion = null;
      this.state.questionSpec = null;
      this.renderNextTask();
    }

    showQuestion(question, context) {
      if (!this.state) return;
      Speech.stop();
      this.state.phase = "question";
      this.state.questionInstanceSeq = (Number(this.state.questionInstanceSeq) || 0) + 1;
      this.state.currentQuestionInstance = this.state.questionInstanceSeq;
      this.state.currentQuestionSettled = false;
      this.state.currentQuestion = question;
      this.state.currentContext = context;
      this.state.hintShown = false;
      this.state.altShown = false;
      this.state.inlineSelectCounter += 1;
      const questionVariant = this.state.inlineSelectCounter;

      const metaPills = [
        `<span class="pill accent">${Renderer.escapeHtml(TYPE_LABELS[question.kind] || question.kind)}</span>`,
        `<span class="pill">${Renderer.escapeHtml(context.retry ? "回炉再考" : (ROLE_LABELS[question.role] || "题目"))}</span>`,
        context.remedy ? `<span class="pill warn">补救中</span>` : "",
        context.final ? `<span class="pill warn">融合挑战</span>` : ""
      ].filter(Boolean).join("");

      this.mount.innerHTML = `
        <article class="question-card" id="activeQuestion">
          <div class="question-meta">
            <div class="question-meta-left">${metaPills}</div>
            <span class="pill">${Renderer.escapeHtml(context.level ? context.level.title : "")}</span>
          </div>
          <h2 class="session-title">${Renderer.escapeHtml(context.point ? context.point.name : "题目")}</h2>
          <p class="session-subtitle">${context.retry ? "换一种问法，再检查一次是否真的掌握。" : `题目 ${Renderer.escapeHtml(context.contextLabel || "")}`}</p>
          <div id="questionStem" class="question-stem"></div>
          <div id="questionImage"></div>
          <div id="questionBody" class="question-body"></div>
          <div id="inlineQuestionNote" class="inline-feedback is-hidden" role="status"></div>
          <div id="feedbackSlot"></div>
          <div id="hintSlot"></div>
          <div id="altSlot"></div>
          <div class="question-actions">
            <button id="submitAnswerBtn" class="button button-primary" type="button">提交答案 <kbd>Enter</kbd></button>
            <button id="questionHintBtn" class="button button-ghost" type="button">提示 <kbd>H</kbd></button>
            <button id="questionAltBtn" class="button button-ghost" type="button">不懂 / 换个讲法</button>
            <button id="skipQuestionBtn" class="button button-ghost" type="button">跳过 <span class="pill warn">待回炉</span></button>
          </div>
        </article>
      `;

      Renderer.renderInto(this.mount.querySelector("#questionStem"), question.stem || "");
      Renderer.renderImage(
        this.mount.querySelector("#questionImage"),
        question.image || "",
        context.material || (this.state.currentTask && this.state.currentTask.material) || this.state.material
      );
      this.mount.querySelector("#submitAnswerBtn").addEventListener("click", () => this.submitQuestion());
      this.mount.querySelector("#questionHintBtn").addEventListener("click", () => this.toggleHint());
      this.mount.querySelector("#questionAltBtn").addEventListener("click", () => this.toggleAltExplanation());
      this.mount.querySelector("#skipQuestionBtn").addEventListener("click", () => this.skipCurrentQuestion());

      const body = this.mount.querySelector("#questionBody");
      this.state.questionSpec = this.createQuestionSpec(question, body, context, questionVariant);
      this.updateStatus(context.point ? context.point.name : "融合挑战");
    }

    createQuestionSpec(question, body, context, questionVariant) {
      switch (question.kind) {
        case "choice":
          return this.setupChoice(question, body);
        case "judge":
          return this.setupJudge(question, body);
        case "match":
          return this.setupMatch(question, body);
        case "classify":
          return this.setupClassify(question, body);
        case "order":
          return this.setupOrder(question, body, questionVariant);
        case "fill":
          return this.setupFill(question, body, questionVariant);
        case "table":
          return this.setupTable(question, body, questionVariant);
        case "steps":
          return this.setupSteps(question, body);
        case "tag":
          return this.setupTag(question, body);
        case "find_error":
          return this.setupFindError(question, body);
        default:
          body.innerHTML = '<div class="inline-feedback error">当前题型无法显示，请检查资料的 kind 字段。</div>';
          return { evaluate: () => ({ status: "wrong", message: "未知题型。" }) };
      }
    }

    createAttemptTracker() {
      return {
        usedHint: false,
        usedAlt: false,
        hadWrong: false,
        skipped: false,
        firstTryCorrect: true,
        remedyPassed: false,
        remedyWrong: false,
        lastKind: "",
        lastQuestionId: ""
      };
    }

    createAttemptTrackerFrom(saved) {
      const tracker = this.createAttemptTracker();
      if (!saved || typeof saved !== "object") return tracker;
      [
        "usedHint",
        "usedAlt",
        "hadWrong",
        "skipped",
        "firstTryCorrect",
        "remedyPassed",
        "remedyWrong"
      ].forEach((key) => {
        if (saved[key] != null) tracker[key] = Boolean(saved[key]);
      });
      tracker.lastKind = String(saved.lastKind || "");
      tracker.lastQuestionId = String(saved.lastQuestionId || "");
      return tracker;
    }

    previousTeachForStep(point, stepIndex) {
      const steps = point && point.lesson_steps || [];
      for (let index = Math.min(stepIndex - 1, steps.length - 1); index >= 0; index -= 1) {
        const step = steps[index];
        if (step && step.kind === "teach" && step.text) return step.text;
      }
      return "";
    }

    insertLessonRecap(text, title) {
      if (!this.mount || !text) return;
      const stem = this.mount.querySelector("#questionStem");
      if (!stem) return;
      const details = document.createElement("details");
      details.className = "lesson-recap";
      const summary = document.createElement("summary");
      summary.textContent = title || "回看刚才的讲解";
      const body = document.createElement("div");
      body.className = "lesson-recap-body";
      Renderer.renderInto(body, text);
      details.appendChild(summary);
      details.appendChild(body);
      stem.parentNode.insertBefore(details, stem);
    }

    syncV1Point(patch) {
      if (!this.state || !this.state.v1 || !this.state.currentTask || !this.state.currentTask.point) {
        return;
      }
      const pointId = this.state.currentTask.point.id;
      const previous = this.state.v1.points[pointId] || V1Progress.pointRun();
      this.state.v1.currentPointId = pointId;
      this.state.v1.points[pointId] = {
        ...previous,
        ...(patch || {})
      };
    }

    recordV1Outcome(result, context) {
      if (!this.state || !context || !context.v1Point) return;
      const isCorrect = result.status === "correct";
      const nextIndex = context.v1QuestionIndex + (isCorrect ? 1 : 0);
      this.syncV1Point({
        stage: isCorrect && nextIndex >= context.v1QuestionCount ? "done" : "question",
        questionIndex: nextIndex,
        remedyIndex: this.state.pointRun ? this.state.pointRun.remedyIndex : 0,
        failedKind: isCorrect
          ? (this.state.pointRun && this.state.pointRun.failedKind || "")
          : (this.state.currentQuestion && this.state.currentQuestion.kind || ""),
        attempt: this.state.attemptTracker
      });
      this.persistProgress(true);
    }

    async completeV1Point(task) {
      if (!this.state || !task || !task.point || this.state.v1Completing) return;
      this.state.v1Completing = true;
      const point = task.point;
      const run = this.state.pointRun;
      const completion = V1Progress.claimCompletion(this.state.v1, point.id);
      this.state.v1 = completion.progress;
      this.state.v1.currentPointId = point.id;
      this.state.v1.points[point.id] = {
        ...(this.state.v1.points[point.id] || V1Progress.pointRun()),
        stage: "done",
        questionIndex: Math.max(0, run && run.questions ? run.questions.length : 0),
        remedyIndex: run ? run.remedyIndex : 0,
        failedKind: run ? run.failedKind : "",
        attempt: this.state.attemptTracker
      };
      this.persistProgress(true);
      try {
        if (completion.claimed) {
          const attempt = this.state.attemptTracker || this.createAttemptTracker();
          await SRS.rate({
            materialId: this.state.material.id,
            pointId: point.id,
            rating: SRS.ratingFor(attempt),
            kind: attempt.lastKind,
            questionId: attempt.lastQuestionId,
            mode: "learn",
            hadWrong: attempt.hadWrong,
            firstTryCorrect: attempt.firstTryCorrect,
            usedHint: attempt.usedHint,
            usedAlt: attempt.usedAlt,
            remedyPassed: attempt.remedyPassed,
            skipped: false,
            wrongBookMode: false
          });
          this.onSrsChange();
        }
        this.markPassed(task);
      } catch (error) {
        console.error("SRS 写入失败", error);
        this.state.v1 = V1Progress.releaseCompletion(this.state.v1, point.id);
        this.persistProgress(true);
        this.notify(`知识点已完成，但复习排期保存失败：${error.message}`, "error", 6000);
      } finally {
        this.state.v1Completing = false;
      }
      this.nextTask();
    }

    showInlineNote(message, type) {
      const note = this.mount && this.mount.querySelector("#inlineQuestionNote");
      if (!note) return;
      note.className = `inline-feedback ${type || "info"}`;
      note.textContent = message;
      note.classList.remove("is-hidden");
    }

    clearInlineNote() {
      const note = this.mount && this.mount.querySelector("#inlineQuestionNote");
      if (!note) return;
      note.className = "inline-feedback is-hidden";
      note.textContent = "";
    }

    emitAnswerResult(result, context) {
      if (!this.state || !result || this.state.currentQuestionSettled) return null;
      if (result.status !== "correct" && result.status !== "wrong") return null;
      this.state.currentQuestionSettled = true;
      const task = this.state.currentTask || {};
      const question = this.state.currentQuestion || {};
      const activeMaterial = (context && context.material)
        || task.material
        || this.state.material
        || {};
      const isFinal = Boolean((context && context.final) || task.kind === "final");
      const isRemedy = Boolean(context && (context.v2Remedy || context.remedy || context.retry));
      let source = "v1";
      if (isFinal) source = "final";
      else if (context && context.v2Check) source = "v2";
      else if (isRemedy) source = "remedy";
      else if (context && context.reviewPoint) source = "review";
      const mode = isFinal
        ? "final"
        : (this.state.wrongBookMode
          ? "wrong"
          : ((this.state.mode === "review" || this.state.crossMaterialReview) ? "review" : "learn"));
      const pointId = isFinal
        ? null
        : ((context && context.point && context.point.id)
          || (task.point && task.point.id)
          || null);
      const hasQuestionId = question.id != null && String(question.id).trim() !== "";
      const event = {
        materialId: activeMaterial.id || "",
        pointId,
        questionId: hasQuestionId ? String(question.id) : null,
        finalIndex: isFinal ? Math.max(0, Math.floor(Number(task.questionIndex) || 0)) : null,
        mode,
        source,
        correct: result.status === "correct"
      };
      let reward = null;
      try {
        reward = this.onAnswerResult(event);
      } catch (error) {
        console.warn("答题结果回调失败，学习流程继续。", error);
      }
      this.state.lastAnswerReward = reward == null ? null : reward;
      return reward;
    }

    submitQuestion() {
      if (!this.state) return;
      if (this.state.phase === "feedback") {
        if (this.state.feedbackPrimary) this.state.feedbackPrimary();
        return;
      }
      if (this.state.phase !== "question" || !this.state.questionSpec) return;
      let result;
      try {
        result = this.state.questionSpec.evaluate();
      } catch (error) {
        console.error("题目判定失败", error);
        this.notify(`题目判定出错：${error.message || "未知错误"}`, "error");
        return;
      }
      if (!result) return;
      if (result.status === "incomplete") {
        this.showInlineNote(result.message || "请先完成作答。", "info");
        return;
      }
      if (result.status === "progress") {
        this.showInlineNote(result.message || "这一步正确，继续。", "success");
        return;
      }
      this.clearInlineNote();
      this.state.phase = "feedback";
      this.lockQuestionInputs();
      this.applyAnswerHighlights(result);
      this.recordAttemptOutcome(result, this.state.currentContext);
      this.emitAnswerResult(result, this.state.currentContext);
      if (result.status === "correct") {
        this.state.stats.correct += 1;
        this.handleCorrect(result);
      } else {
        this.state.stats.wrong += 1;
        this.handleWrong(result);
      }
    }

    recordAttemptOutcome(result, context) {
      if (!this.state.attemptTracker) this.state.attemptTracker = this.createAttemptTracker();
      const attempt = this.state.attemptTracker;
      const question = this.state.currentQuestion;
      if (question) {
        attempt.lastKind = question.kind;
        attempt.lastQuestionId = SRS.questionKey(question) || "";
      }
      if (result.status === "wrong") {
        attempt.hadWrong = true;
        attempt.firstTryCorrect = false;
        if (context && context.remedy) attempt.remedyWrong = true;
      }
      if (result.status === "correct" && context && context.remedy) {
        attempt.remedyPassed = true;
      }
      if (this.state.v2Mode && context && context.v2Check && context.v2QuestionId) {
        this.state.v2Run = V2Progress.recordCheck(
          this.state.v2Run,
          context.v2QuestionId,
          result.status === "correct" ? "correct" : "wrong"
        );
        this.persistV2Progress(true);
      }
      if (context && context.v1Point) {
        this.recordV1Outcome(result, context);
      }
    }

    lockQuestionInputs() {
      const card = this.mount && this.mount.querySelector("#activeQuestion");
      if (!card) return;
      card.querySelectorAll("#questionBody button, #questionBody select, #questionBody input").forEach((element) => {
        element.disabled = true;
      });
      const submit = card.querySelector("#submitAnswerBtn");
      if (submit) submit.disabled = true;
    }

    applyAnswerHighlights(result) {
      const question = this.state.currentQuestion;
      const context = this.state.currentContext;
      if (!question || !context) return;
      if (question.kind === "choice" && result.selectedOriginal != null) {
        const selected = this.mount.querySelector(`[data-original-option="${escapeCssValue(result.selectedOriginal)}"]`);
        if (selected) selected.classList.add(result.status === "correct" ? "is-correct" : "is-wrong");
        const correct = this.mount.querySelector(`[data-original-option="${escapeCssValue(question.answer)}"]`);
        if (correct) correct.classList.add("is-correct");
      }
      if (question.kind === "judge" && this.mount) {
        const buttons = this.mount.querySelectorAll(".judge-options .option-button");
        buttons.forEach((element) => {
          if (element.matches(`[data-value="${String(question.answer)}"]`)) element.classList.add("is-correct");
        });
      }
    }

    handleCorrect(result) {
      const context = this.state.currentContext;
      const title = context && context.v2Remedy
        ? "补救完成。"
        : (context && context.reviewPoint
        ? "这次记住了。"
        : (context && context.retry ? "这次接住了。" : "正确，继续保持。"));
      this.showFeedback({
        correct: true,
        title,
        message: result.message || (context && context.v2Remedy
          ? "补救题已答对，现在回到原来的练习。"
          : "思路正确，可以进入下一步。"),
        buttonLabel: context && context.v2Remedy
          ? "回到原题"
          : (context && context.v2Check
            ? "继续下一小段"
            : (context && context.v1Point
              ? (context.v1QuestionIndex + 1 < context.v1QuestionCount
                ? "回答下一道检查题"
                : "完成本知识点")
              : (context && context.final ? "继续最终关" : "继续"))),
        onPrimary: () => {
          if (context && context.onCorrect) context.onCorrect();
        }
      });
    }

    handleWrong(result) {
      const context = this.state.currentContext;
      const question = this.state.currentQuestion;
      if (context && context.v2Check) {
        const point = this.state.currentTask.point;
        const remedy = (point.questions || []).find((item) => item.role === "remedy");
        const actions = [{
          label: "再试一次",
          className: "button button-primary compact",
          action: () => this.showV2Check(
            question,
            context.v2StepIndex,
            context.v2StepCount
          )
        }];
        if (remedy) {
          actions.push({
            label: "做本点补救题",
            className: "button button-secondary compact",
            action: () => this.showV2Remedy(remedy)
          });
        }
        if (context.v2StepIndex > 0) {
          actions.push({
            label: "上一步",
            className: "button button-ghost compact",
            action: () => this.previousV2Step()
          });
        }
        this.showFeedback({
          correct: false,
          title: "这次还没有答对。",
          message: result.message || "再看一次题目依据，或先做本点补救题。",
          secondaryMessage: this.wrongOptionNote(question, result),
          actions
        });
        return;
      }
      if (context && context.v2Remedy) {
        this.showFeedback({
          correct: false,
          title: "补救题还差一点。",
          message: result.message || "回到原题后可以再核对一次条件。",
          secondaryMessage: this.wrongOptionNote(question, result),
          actions: [
            {
              label: "再做一次补救",
              className: "button button-secondary compact",
              action: () => this.showV2Remedy(question)
            },
            {
              label: "回到原题",
              className: "button button-primary compact",
              action: () => this.returnToV2Check()
            }
          ]
        });
        return;
      }
      let nextLabel = "继续";
      let message = result.message || "先记住这一步的关键区别。";
      if (context && context.reviewPoint && !context.remedy) {
        nextLabel = this.state.pointRun && this.state.pointRun.remedy ? "进入补救题" : "记录本次复习";
      } else if (context && context.retry) {
        nextLabel = "稍后再回炉";
      } else if (context && context.remedy) {
        nextLabel = "查看回炉安排";
      } else if (context && !context.final && this.state.pointRun && this.state.pointRun.remedies.length) {
        nextLabel = "开始补救题";
      } else if (context && context.final) {
        nextLabel = "标记相关知识点";
      } else {
        nextLabel = "标为待回炉";
      }

      const optionNote = this.wrongOptionNote(question, result);
      const reviewTeaching = (context && context.point && context.point.lesson_steps || [])
        .filter((step) => step && step.kind === "teach" && step.text)
        .map((step) => step.text)
        .join("\n\n");
      const reviewCard = context && context.reviewPoint && !context.remedy ? {
        point: context.point,
        front: context.point.card && context.point.card.front || "先回忆本知识点的关键条件。",
        back: context.point.card && context.point.card.back || reviewTeaching,
        explanation: question.explain,
        hint: context.point.hint,
        altExplanation: context.point.alt_explanation
      } : null;
      this.showFeedback({
        correct: false,
        title: "还差一点。",
        message,
        secondaryMessage: optionNote,
        reviewCard,
        buttonLabel: nextLabel,
        onPrimary: () => {
          if (context && context.onWrong) context.onWrong();
        }
      });
    }

    wrongOptionNote(question, result) {
      if (!question || question.kind !== "choice") return "";
      const selected = result.selectedOriginal;
      if (selected == null || !Array.isArray(question.option_notes)) return "";
      const note = question.option_notes[selected];
      return note ? Renderer.truncate(note, 55) : "";
    }

    showFeedback(options) {
      const slot = this.mount && this.mount.querySelector("#feedbackSlot");
      if (!slot) return;
      slot.innerHTML = "";
      const panel = document.createElement("div");
      panel.className = `feedback-panel${options.correct ? " is-correct" : ""}`;
      const title = document.createElement("p");
      title.className = "feedback-title";
      title.textContent = options.title;
      const body = document.createElement("div");
      body.className = "feedback-body";
      Renderer.renderInto(body, options.message);
      panel.appendChild(title);
      panel.appendChild(body);
      if (options.secondaryMessage) {
        const secondary = document.createElement("div");
        secondary.className = "feedback-body";
        secondary.style.marginTop = "7px";
        Renderer.renderInto(secondary, options.secondaryMessage);
        panel.appendChild(secondary);
      }
      if (options.reviewCard) {
        const recall = document.createElement("div");
        recall.className = "review-recall-card";
        const recallTitle = document.createElement("p");
        recallTitle.className = "feedback-title";
        recallTitle.textContent = "知识卡回顾";
        recall.appendChild(recallTitle);
        const front = document.createElement("div");
        const frontLabel = document.createElement("strong");
        frontLabel.textContent = "正面钩子";
        front.appendChild(frontLabel);
        const frontBody = document.createElement("div");
        Renderer.renderInto(frontBody, options.reviewCard.front || "");
        front.appendChild(frontBody);
        recall.appendChild(front);
        const back = document.createElement("div");
        back.className = "review-card-back";
        const backLabel = document.createElement("strong");
        backLabel.textContent = "讲解";
        back.appendChild(backLabel);
        const backBody = document.createElement("div");
        Renderer.renderInto(backBody, options.reviewCard.back || options.reviewCard.explanation || "");
        back.appendChild(backBody);
        recall.appendChild(back);
        if (options.reviewCard.hint) {
          const hint = document.createElement("div");
          hint.className = "review-card-extra";
          Renderer.renderInto(hint, options.reviewCard.hint);
          recall.appendChild(hint);
        }
        panel.appendChild(recall);
      }
      const actions = document.createElement("div");
      actions.className = "feedback-actions";
      const actionOptions = Array.isArray(options.actions) && options.actions.length
        ? options.actions
        : [{
          label: options.buttonLabel || "继续",
          className: "button button-primary compact",
          action: options.onPrimary
        }];
      let primary = null;
      actionOptions.forEach((actionOption) => {
        const actionButton = button(
          actionOption.label,
          actionOption.className || "button",
          () => {
            if (this.state) this.state.phase = "transition";
            if (typeof actionOption.action === "function") actionOption.action();
          }
        );
        actions.appendChild(actionButton);
        if (!primary) primary = actionButton;
      });
      panel.appendChild(actions);
      slot.appendChild(panel);
      this.state.feedbackPrimary = () => {
        if (primary) primary.click();
      };
      if (primary) primary.focus();
    }

    toggleHint() {
      if (!this.state) return;
      if (this.state.v2Mode && this.state.phase === "v2Step") {
        this.toggleV2StudyDetail("hint");
        return;
      }
      if (this.state.phase === "card") {
        if (this.state.attemptTracker) this.state.attemptTracker.usedHint = true;
        const slot = this.mount.querySelector("#cardHintSlot");
        if (!slot) return;
        if (slot.firstChild) {
          slot.replaceChildren();
          return;
        }
        const panel = document.createElement("div");
        panel.className = "hint-panel";
        Renderer.renderInto(panel, this.state.currentTask.point.hint || "这份资料暂时没有提供提示。");
        slot.appendChild(panel);
        return;
      }
      if (this.state.phase !== "question" && this.state.phase !== "feedback") return;
      if (this.state.attemptTracker) this.state.attemptTracker.usedHint = true;
      const slot = this.mount.querySelector("#hintSlot");
      if (!slot) return;
      if (this.state.hintShown) {
        slot.replaceChildren();
        this.state.hintShown = false;
        return;
      }
      const point = this.state.currentContext && this.state.currentContext.point || {};
      const panel = document.createElement("div");
      panel.className = "hint-panel";
      Renderer.renderInto(panel, point.hint || "这份资料暂时没有提供提示。");
      slot.replaceChildren(panel);
      this.state.hintShown = true;
    }

    toggleAltExplanation() {
      if (!this.state) return;
      if (this.state.v2Mode && this.state.phase === "v2Step") {
        this.toggleV2StudyDetail("alt");
        return;
      }
      if (this.state.phase !== "question" && this.state.phase !== "feedback") return;
      if (this.state.attemptTracker) this.state.attemptTracker.usedAlt = true;
      const slot = this.mount.querySelector("#altSlot");
      if (!slot) return;
      if (this.state.altShown) {
        slot.replaceChildren();
        this.state.altShown = false;
        return;
      }
      const point = this.state.currentContext && this.state.currentContext.point || {};
      const panel = document.createElement("div");
      panel.className = "alt-panel";
      const title = document.createElement("p");
      title.className = "feedback-title";
      title.textContent = "换一种讲法";
      panel.appendChild(title);
      const body = document.createElement("div");
      body.className = "feedback-body";
      Renderer.renderInto(body, point.alt_explanation || "暂时没有备用讲解。");
      panel.appendChild(body);
      slot.replaceChildren(panel);
      this.state.altShown = true;
    }

    async skipCurrentQuestion() {
      if (!this.state || this.state.phase !== "question") return;
      this.state.stats.skipped += 1;
      this.state.phase = "feedback";
      this.lockQuestionInputs();
      const context = this.state.currentContext;
      const question = this.state.currentQuestion;
      if (!this.state.attemptTracker) this.state.attemptTracker = this.createAttemptTracker();
      this.state.attemptTracker.skipped = true;
      this.state.attemptTracker.hadWrong = true;
      this.state.attemptTracker.firstTryCorrect = false;
      this.state.attemptTracker.lastKind = question.kind;
      this.state.attemptTracker.lastQuestionId = SRS.questionKey(question) || "";

      if (context.reviewPoint) {
        const task = this.state.currentTask;
        await this.finalizeReviewPoint(task, "Again");
        this.showFeedback({
          correct: false,
          title: "本题已重置到明天。",
          message: "跳过的知识点已按 Again 处理，并加入错题本。",
          buttonLabel: "继续复习",
          onPrimary: () => this.nextTask()
        });
        return;
      }

      if (context.retry) {
        const task = this.state.currentTask;
        await this.finalizeLearningPoint(task, "Again");
        this.markPending(task, question.kind);
        this.showFeedback({
          correct: false,
          title: "这张卡先留到下一轮。",
          message: "跳过不代表掌握。它会在稍后换一种题型再次出现。",
          buttonLabel: "继续",
          onPrimary: () => this.nextTask()
        });
        return;
      }
      if (context.remedy) {
        const task = this.state.pointRun.task;
        await this.finalizeLearningPoint(task, "Again");
        this.markPending(task, question.kind);
        this.showFeedback({
          correct: false,
          title: "已标记待回炉。",
          message: "补救题跳过，不计为通过。",
          buttonLabel: "下一题",
          onPrimary: () => this.nextTask()
        });
        return;
      }
      if (context.final) {
        (question.related || []).forEach((pointId) => {
          const row = this.pendingFromPointId(pointId);
          if (row) {
            this.state.pending.set(pointId, row);
            this.scheduleRetry(row, question.kind);
          }
        });
        await this.rateRelatedPointsAgain(question);
        this.persistProgress();
        this.showFeedback({
          correct: false,
          title: "已跳过融合题。",
          message: "题目关联的知识点已经加入待回炉。",
          buttonLabel: "继续",
          onPrimary: () => this.nextTask()
        });
        return;
      }

      await this.finalizeLearningPoint(this.state.currentTask, "Again");
      this.markPending(this.state.currentTask, question.kind);
      this.showFeedback({
        correct: false,
        title: "已跳过，稍后会再考。",
        message: "系统会在隔 2–3 个知识点后，换一种能用的题型再问一次。",
        buttonLabel: "下一题",
        onPrimary: () => this.nextTask()
      });
    }

    markPassed(task) {
      if (!this.state || !task || !task.point) return;
      this.state.passed.add(task.point.id);
      this.state.pending.delete(task.point.id);
      this.persistProgress(true);
    }

    markPending(task, failedKind) {
      if (!this.state || !task || !task.point) return;
      const row = {
        pointId: task.point.id,
        levelId: task.level ? task.level.id : "",
        levelIndex: task.levelIndex,
        name: task.point.name,
        lastKind: failedKind || ""
      };
      this.state.pending.set(task.point.id, row);
      this.state.passed.delete(task.point.id);
      if (this.state.v1 && this.state.v1.currentPointId === task.point.id) {
        this.syncV1Point({
          stage: "card",
          questionIndex: 0,
          remedyIndex: 0,
          failedKind: "",
          attempt: this.createAttemptTracker()
        });
        this.state.v1.currentPointId = "";
      }
      this.scheduleRetry(row, failedKind);
      this.persistProgress(true);
    }

    scheduleRetry(row, failedKind) {
      if (!this.state || !row || !row.pointId) return;
      const futureStart = this.state.taskIndex + 1;
      for (let index = this.state.tasks.length - 1; index >= futureStart; index -= 1) {
        const task = this.state.tasks[index];
        if (task.retry && task.point && task.point.id === row.pointId) {
          this.state.tasks.splice(index, 1);
        }
      }
      const retryTask = this.makeRetryTask(row, failedKind);
      if (!retryTask.point) return;
      const gap = 2 + Math.floor(Math.random() * 2);
      let insertAt = this.state.taskIndex + 1 + gap;
      const firstFinalAfter = this.state.tasks.findIndex((task, index) =>
        index >= futureStart && task.kind === "final"
      );
      if (firstFinalAfter !== -1) insertAt = Math.min(insertAt, firstFinalAfter);
      insertAt = Math.max(futureStart, Math.min(insertAt, this.state.tasks.length));
      this.state.tasks.splice(insertAt, 0, retryTask);
    }

    persistProgress(immediate) {
      if (!this.state) return;
      const material = this.state.material;
      material.progress = material.progress || {};
      material.progress.passed = Array.from(this.state.passed);
      material.progress.pending = Array.from(this.state.pending.values()).map((row) => ({
        pointId: row.pointId,
        levelId: row.levelId || "",
        levelIndex: row.levelIndex || 0,
        name: row.name || row.pointId,
        lastKind: row.lastKind || ""
      }));
      if (this.state.v1) {
        material.progress.v1 = V1Progress.normalize(this.state.v1, this.state.passed);
      }
      material.progress.lastMode = this.state.mode;
      material.progress.lastOpenedAt = new Date().toISOString();
      this.onProgress(material, Boolean(immediate));
    }

    showSummary() {
      if (!this.state || !this.mount) return;
      document.removeEventListener("keydown", this.handleKeydown);
      this.state.phase = "summary";
      const reviewSummary = this.state.mode === "review" || this.state.crossMaterialReview;
      if (!reviewSummary) this.persistProgress();
      const summary = reviewSummary
        ? "本次复习已结束。\n\n到期的知识点已根据答题表现自动更新下一次复习日期。"
        : (this.state.material.data.summary_md || "本次学习已完成。\n\n建议稍后打开「复习模式」，再次检查最容易混淆的知识点。");
      const elapsedMinutes = Math.max(1, Math.round((Date.now() - this.state.stats.startedAt) / 60000));
      const metrics = reviewSummary
        ? `
          <div><strong>${this.state.reviewStats.reviewed}</strong><span>复习知识点</span></div>
          <div><strong>${this.state.reviewStats.remembered}</strong><span>记住</span></div>
          <div><strong>${this.state.reviewStats.reset}</strong><span>重置到明天</span></div>
        `
        : `
          <div><strong>${this.state.stats.correct}</strong><span>答对题次</span></div>
          <div><strong>${this.state.stats.wrong}</strong><span>答错题次</span></div>
          <div><strong>${elapsedMinutes}</strong><span>学习分钟</span></div>
        `;
      this.mount.innerHTML = `
        <article class="summary-card">
          <div class="summary-card-header">
            <p class="eyebrow">${reviewSummary ? "REVIEW COMPLETE" : "SESSION COMPLETE"}</p>
            <h2>${reviewSummary ? "本次复习完成" : "本次闯关结算"}</h2>
            <p class="session-subtitle">${reviewSummary
              ? `复习 ${this.state.reviewStats.reviewed} 个，一次或补救后记住 ${this.state.reviewStats.remembered} 个，重置 ${this.state.reviewStats.reset} 个。`
              : `你已通过 ${this.state.passed.size} 个知识点。错题与跳过项已保存在本机进度中。`}</p>
          </div>
          <div class="result-metrics">${metrics}</div>
          <section id="summaryGameRewards" class="summary-game-rewards" aria-label="本次养成收获"></section>
          <div id="summaryMarkdown"></div>
          <div class="summary-actions">
            <button id="copySummaryBtn" class="button button-secondary" type="button">复制 Markdown 原文</button>
            <button id="summaryContinueBtn" class="button button-primary" type="button">${reviewSummary ? "返回复习入口" : "返回课程地图"}</button>
          </div>
        </article>
      `;
      Renderer.renderInto(this.mount.querySelector("#summaryMarkdown"), summary);
      this.mount.querySelector("#copySummaryBtn").addEventListener("click", () => {
        this.copyText(summary).then(() => this.notify("结算 Markdown 已复制。", "success"))
          .catch(() => this.notify("复制失败，请手动选择文本复制。", "error"));
      });
      this.mount.querySelector("#summaryContinueBtn").addEventListener("click", () => {
        this.onFinished(this.state.material);
      });
      if (this.progressLabel) this.progressLabel.textContent = reviewSummary ? "复习完成" : "学习完成";
      if (this.statusBar) {
        this.statusBar.replaceChildren();
        const text = document.createElement("span");
        text.textContent = reviewSummary
          ? `复习 ${this.state.reviewStats.reviewed} 个 │ 记住 ${this.state.reviewStats.remembered} 个 │ 重置 ${this.state.reviewStats.reset} 个 │ Good ${this.state.reviewStats.good} · Hard ${this.state.reviewStats.hard} · Again ${this.state.reviewStats.again}`
          : `本次共答 ${this.state.stats.correct + this.state.stats.wrong} 题 │ 已通过 ${this.state.passed.size} 个知识点 │ 会话回炉 ${this.state.stats.retried} 次`;
        this.statusBar.appendChild(text);
      }
    }

    async copyText(text) {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return;
      }
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const succeeded = document.execCommand("copy");
      textarea.remove();
      if (!succeeded) throw new Error("clipboard unavailable");
    }

    handleKeydown(event) {
      if (!this.state) return;
      const target = event.target;
      if (target && (
        target.matches("input, textarea, select") ||
        target.isContentEditable ||
        document.querySelector(".modal:not(.is-hidden)")
      )) return;

      if (event.code === "Space") {
        if (this.state.phase === "card") {
          event.preventDefault();
          if (!this.state.flipped) {
            this.mount.querySelector("#flipCard").click();
          }
        }
        return;
      }

      if (event.key === "Enter") {
        if (this.state.phase === "card" && this.state.flipped) {
          event.preventDefault();
          this.startPointQuestions();
          return;
        }
        if (this.state.phase === "question" || this.state.phase === "feedback") {
          event.preventDefault();
          this.submitQuestion();
        }
        return;
      }

      if (event.key.toLowerCase() === "h") {
        event.preventDefault();
        this.toggleHint();
        return;
      }

      if (/^[1-4]$/.test(event.key) && this.state.phase === "question") {
        const options = Array.from(this.mount.querySelectorAll(".option-button:not(:disabled)"));
        const option = options[Number(event.key) - 1];
        if (option) {
          event.preventDefault();
          option.click();
        }
      }
    }

    buildOptionButton(label, text, selected, onClick, attributes) {
      const element = document.createElement("button");
      element.type = "button";
      element.className = `option-button${selected ? " is-selected" : ""}`;
      if (attributes) {
        Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
      }
      const key = document.createElement("span");
      key.className = "option-key";
      key.textContent = label;
      const content = document.createElement("span");
      content.className = "option-text";
      Renderer.renderInto(content, text);
      element.appendChild(key);
      element.appendChild(content);
      element.addEventListener("click", onClick);
      return element;
    }

    setupChoice(question, body) {
      const options = shuffle(question.options.map((text, index) => ({ text, original: index })));
      const state = { selected: null };
      const list = document.createElement("div");
      list.className = "option-list";
      const draw = () => {
        list.replaceChildren();
        options.forEach((option, index) => {
          list.appendChild(this.buildOptionButton(
            String(index + 1),
            option.text,
            state.selected === option.original,
            () => {
              state.selected = option.original;
              this.clearInlineNote();
              draw();
            },
            { "data-original-option": String(option.original) }
          ));
        });
      };
      draw();
      body.appendChild(list);
      return {
        evaluate() {
          if (state.selected == null) return { status: "incomplete", message: "先选择一个答案。" };
          return {
            status: state.selected === question.answer ? "correct" : "wrong",
            selectedOriginal: state.selected,
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupJudge(question, body) {
      const state = { selected: null };
      const list = document.createElement("div");
      list.className = "judge-options";
      const draw = () => {
        list.replaceChildren();
        [
          { value: true, label: "正确", key: "1" },
          { value: false, label: "错误", key: "2" }
        ].forEach((item) => {
          const element = button(`${item.key}  ${item.label}`, `option-button${state.selected === item.value ? " is-selected" : ""}`, () => {
            state.selected = item.value;
            this.clearInlineNote();
            draw();
          });
          element.dataset.value = String(item.value);
          list.appendChild(element);
        });
      };
      draw();
      body.appendChild(list);
      return {
        evaluate() {
          if (state.selected == null) return { status: "incomplete", message: "请判断这句话正确或错误。" };
          return {
            status: state.selected === question.answer ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupMatch(question, body) {
      const leftItems = question.pairs.map((pair, index) => ({ id: index, text: pair[0] }));
      const rightItems = shuffle(question.pairs.map((pair, index) => ({ id: index, text: pair[1] })));
      const state = { matches: {}, activeLeft: null };

      const board = document.createElement("div");
      board.className = "match-board";
      body.appendChild(board);

      const draw = () => {
        board.replaceChildren();
        const leftColumn = document.createElement("div");
        leftColumn.className = "match-column";
        const leftTitle = document.createElement("div");
        leftTitle.className = "match-column-title";
        leftTitle.textContent = "STEP 1 · 点左边";
        leftColumn.appendChild(leftTitle);

        const rightColumn = document.createElement("div");
        rightColumn.className = "match-column";
        const rightTitle = document.createElement("div");
        rightTitle.className = "match-column-title";
        rightTitle.textContent = "STEP 2 · 点右边";
        rightColumn.appendChild(rightTitle);

        leftItems.forEach((item) => {
          const element = button("", "match-item", () => {
            state.activeLeft = item.id;
            this.clearInlineNote();
            draw();
          });
          const text = markdownSpan(item.text, "option-text");
          element.appendChild(text);
          if (state.activeLeft === item.id) element.classList.add("is-active");
          if (state.matches[item.id] != null) {
            element.classList.add("is-paired");
            const badge = document.createElement("small");
            badge.className = "match-pair-badge";
            badge.textContent = `已配：${question.pairs[state.matches[item.id]][1]}`;
            element.appendChild(badge);
          }
          leftColumn.appendChild(element);
        });

        rightItems.forEach((item) => {
          const element = button("", "match-item", () => {
            if (state.activeLeft == null) {
              this.showInlineNote("先点左侧的一项，再点右侧。", "info");
              return;
            }
            Object.keys(state.matches).forEach((leftKey) => {
              if (state.matches[leftKey] === item.id) delete state.matches[leftKey];
            });
            state.matches[state.activeLeft] = item.id;
            state.activeLeft = null;
            this.clearInlineNote();
            draw();
          });
          const text = markdownSpan(item.text, "option-text");
          element.appendChild(text);
          const owners = Object.entries(state.matches)
            .filter((entry) => entry[1] === item.id)
            .map((entry) => Number(entry[0]) + 1);
          if (owners.length) {
            element.classList.add("is-paired");
            const badge = document.createElement("small");
            badge.className = "match-pair-badge";
            Renderer.renderInto(badge, `← 左 ${owners.join("、")}`);
            element.appendChild(badge);
          }
          rightColumn.appendChild(element);
        });
        board.appendChild(leftColumn);
        board.appendChild(rightColumn);
      };
      draw();

      return {
        evaluate() {
          if (Object.keys(state.matches).length < question.pairs.length) {
            return { status: "incomplete", message: "请把左侧每一项都配对。" };
          }
          const correct = question.pairs.every((pair, index) => state.matches[index] === index);
          return {
            status: correct ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupClassify(question, body) {
      const items = shuffle(question.items.map((item, index) => ({ ...item, original: index })));
      const state = { assignments: {} };
      const list = document.createElement("div");
      list.className = "classify-list";
      body.appendChild(list);
      const draw = () => {
        list.replaceChildren();
        items.forEach((item) => {
          const row = document.createElement("div");
          row.className = "classify-row";
          const word = document.createElement("span");
          word.className = "classify-word";
          Renderer.renderInto(word, item.text);
          row.appendChild(word);
          const buckets = document.createElement("div");
          buckets.className = "bucket-buttons";
          question.buckets.forEach((bucketName) => {
            const selected = state.assignments[item.original] === bucketName;
            buckets.appendChild(button(bucketName, `bucket-button${selected ? " is-selected" : ""}`, () => {
              state.assignments[item.original] = bucketName;
              this.clearInlineNote();
              draw();
            }));
          });
          row.appendChild(buckets);
          list.appendChild(row);
        });
      };
      draw();
      return {
        evaluate() {
          if (Object.keys(state.assignments).length < items.length) {
            return { status: "incomplete", message: "请给每张词卡选择一个类别。" };
          }
          const correct = items.every((item) => state.assignments[item.original] === item.bucket);
          return {
            status: correct ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupOrder(question, body, variant) {
      let pool = shuffle(question.steps.map((text, index) => ({ text, original: index })));
      if (pool.every((item, index) => item.original === index) && pool.length > 1) {
        pool = pool.slice(1).concat(pool[0]);
      }
      if (variant % 2 === 0 && pool.length > 2 && pool[0].original < pool[1].original) {
        [pool[0], pool[1]] = [pool[1], pool[0]];
      }
      const state = { order: [] };
      const helper = document.createElement("p");
      helper.className = "question-prompt";
      helper.textContent = "从上方卡片依次点击排入下方；点击已排卡片可撤销。";
      const sequence = document.createElement("div");
      sequence.className = "order-sequence";
      const poolElement = document.createElement("div");
      poolElement.className = "order-pool";
      body.appendChild(helper);
      body.appendChild(sequence);
      const spacer = document.createElement("div");
      spacer.style.height = "8px";
      body.appendChild(spacer);
      body.appendChild(poolElement);

      const draw = () => {
        sequence.replaceChildren();
        poolElement.replaceChildren();
        if (!state.order.length) {
          const placeholder = document.createElement("span");
          placeholder.className = "question-prompt";
          placeholder.textContent = "排好的步骤会出现在这里";
          sequence.appendChild(placeholder);
        }
        state.order.forEach((original, index) => {
          const element = button("", "order-card is-placed", () => {
            state.order.splice(index, 1);
            this.clearInlineNote();
            draw();
          });
          const number = document.createElement("span");
          number.className = "order-number";
          number.textContent = String(index + 1).padStart(2, "0");
          element.appendChild(number);
          element.appendChild(markdownSpan(question.steps[original]));
          sequence.appendChild(element);
        });
        pool.filter((item) => !state.order.includes(item.original)).forEach((item) => {
          const element = button("", "order-card", () => {
            state.order.push(item.original);
            this.clearInlineNote();
            draw();
          });
          element.appendChild(markdownSpan(item.text));
          poolElement.appendChild(element);
        });
      };
      draw();
      return {
        evaluate() {
          if (state.order.length < question.steps.length) {
            return { status: "incomplete", message: "请把所有步骤都排入下方。" };
          }
          const correct = sameArray(state.order, question.steps.map((_, index) => index));
          return {
            status: correct ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupFill(question, body, variant) {
      const stem = this.mount.querySelector("#questionStem");
      if (!stem) {
        body.innerHTML = '<div class="inline-feedback error">行内填空题缺少题干容器。</div>';
        return { evaluate: () => ({ status: "wrong", message: "行内填空题缺少题干容器。" }) };
      }
      body.appendChild(stem);
      const state = { values: {}, selects: {} };

      const selections = question.blanks.map((blank, index) => {
        let options = shuffle(blank.options.slice());
        if (variant % 2 === 0 && options.length > 1 && options[0] === blank.answer) {
          [options[0], options[1]] = [options[1], options[0]];
        }
        return options;
      });

      const walker = document.createTreeWalker(stem, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode);
      textNodes.forEach((textNode) => {
        const source = textNode.nodeValue || "";
        if (!/\{\{\d+\}\}/.test(source)) return;
        const parts = source.split(/(\{\{\d+\}\})/g);
        const fragment = document.createDocumentFragment();
        parts.forEach((part) => {
          const match = part.match(/^\{\{(\d+)\}\}$/);
          if (!match) {
            if (part) fragment.appendChild(document.createTextNode(part));
            return;
          }
          const blankIndex = Number(match[1]) - 1;
          const select = document.createElement("select");
          select.className = "inline-select";
          select.dataset.blank = String(blankIndex);
          const placeholder = document.createElement("option");
          placeholder.value = "";
          placeholder.textContent = "请选择";
          select.appendChild(placeholder);
          (selections[blankIndex] || []).forEach((option) => {
            const item = document.createElement("option");
            item.value = option;
            item.textContent = option;
            select.appendChild(item);
          });
          select.addEventListener("change", () => {
            state.values[blankIndex] = select.value;
            this.clearInlineNote();
          });
          state.selects[blankIndex] = select;
          fragment.appendChild(select);
        });
        textNode.replaceWith(fragment);
      });

      stem.querySelectorAll(".question-stem").forEach((element) => {
        if (element !== stem) element.replaceWith(...element.childNodes);
      });
      stem.querySelectorAll("p").forEach((paragraph) => {
        if (paragraph.childNodes.length === 1 && paragraph.firstChild && paragraph.firstChild.nodeType === Node.ELEMENT_NODE) {
          paragraph.style.display = "inline";
        }
      });

      return {
        evaluate() {
          if (question.blanks.some((blank, index) => !state.values[index])) {
            return { status: "incomplete", message: "每个下拉框都要选择答案。" };
          }
          const correct = question.blanks.every((blank, index) => state.values[index] === blank.answer);
          return {
            status: correct ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupTable(question, body, variant) {
      const table = document.createElement("table");
      table.className = "answer-table";
      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      question.headers.forEach((header) => {
        const th = document.createElement("th");
        Renderer.renderInto(th, header);
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      const state = { values: {} };
      question.rows.forEach((row, rowIndex) => {
        const tr = document.createElement("tr");
        row.forEach((cell, cellIndex) => {
          const td = document.createElement("td");
          if (typeof cell === "string") {
            Renderer.renderInto(td, cell);
          } else {
            let options = shuffle(cell.options.slice());
            if (variant % 2 === 0 && options.length > 1 && options[0] === cell.answer) {
              [options[0], options[1]] = [options[1], options[0]];
            }
            const select = document.createElement("select");
            select.className = "inline-select";
            const placeholder = document.createElement("option");
            placeholder.value = "";
            placeholder.textContent = "请选择";
            select.appendChild(placeholder);
            options.forEach((option) => {
              const item = document.createElement("option");
              item.value = option;
              item.textContent = option;
              select.appendChild(item);
            });
            const key = `${rowIndex}-${cellIndex}`;
            select.addEventListener("change", () => {
              state.values[key] = select.value;
              this.clearInlineNote();
            });
            td.appendChild(select);
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      body.appendChild(table);

      return {
        evaluate() {
          const blanks = [];
          question.rows.forEach((row, rowIndex) => {
            row.forEach((cell, cellIndex) => {
              if (typeof cell !== "string") blanks.push({ rowIndex, cellIndex, answer: cell.answer });
            });
          });
          if (blanks.some((blank) => !state.values[`${blank.rowIndex}-${blank.cellIndex}`])) {
            return { status: "incomplete", message: "请完成表格中的每个下拉框。" };
          }
          const correct = blanks.every((blank) =>
            state.values[`${blank.rowIndex}-${blank.cellIndex}`] === blank.answer
          );
          return {
            status: correct ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupSteps(question, body) {
      const optionsPerStep = question.steps.map((step) => {
        let options = shuffle(step.options.map((text, index) => ({ text, original: index })));
        if (options.length > 1 && options[0].original === 0) {
          [options[0], options[1]] = [options[1], options[0]];
        }
        return options;
      });
      const state = {
        current: 0,
        selected: null,
        completed: {},
        answers: {},
        advancePending: false
      };
      const shell = document.createElement("div");
      shell.className = "steps-shell";
      body.appendChild(shell);

      const draw = () => {
        shell.replaceChildren();
        const index = state.current;
        const step = question.steps[index];
        if (!step) return;
        const block = document.createElement("div");
        block.className = "step-block is-current";
        const label = document.createElement("div");
        label.className = "step-label";
        label.textContent = `STEP ${index + 1} / ${question.steps.length}`;
        block.appendChild(label);
        const prompt = document.createElement("div");
        prompt.className = "rendered";
        Renderer.renderInto(prompt, step.prompt);
        block.appendChild(prompt);

        const options = document.createElement("div");
        options.className = "option-list";
        options.style.marginTop = "10px";
        optionsPerStep[index].forEach((option, optionIndex) => {
          const optionButton = this.buildOptionButton(
            String(optionIndex + 1),
            option.text,
            state.selected === option.original,
            () => {
              if (state.advancePending) return;
              state.selected = option.original;
              this.clearInlineNote();
              draw();
            }
          );
          if (state.advancePending) optionButton.disabled = true;
          options.appendChild(optionButton);
        });
        block.appendChild(options);
        if (state.advancePending) {
          const answer = document.createElement("div");
          answer.className = "step-explain";
          Renderer.renderInto(answer, `已确认：${step.options[state.completed[index]]}`);
          block.appendChild(answer);
          if (step.explain) {
            const explain = document.createElement("div");
            explain.className = "step-explain";
            Renderer.renderInto(explain, step.explain);
            block.appendChild(explain);
          }
          const next = button("继续下一步", "button button-primary compact", () => {
            state.current += 1;
            state.selected = null;
            state.advancePending = false;
            this.clearInlineNote();
            draw();
          });
          next.id = "manualStepContinueBtn";
          next.style.marginTop = "10px";
          block.appendChild(next);
        }
        shell.appendChild(block);
      };
      draw();

      return {
        evaluate() {
          const step = question.steps[state.current];
          if (state.advancePending) {
            return { status: "progress", message: "这一步已答对，请点击「继续下一步」。" };
          }
          if (state.selected == null) return { status: "incomplete", message: "先选择当前小步的答案。" };
          if (state.selected !== step.answer) {
            return {
              status: "wrong",
              message: Renderer.truncate(step.explain || question.explain, 60)
            };
          }
          state.completed[state.current] = state.selected;
          state.answers[state.current] = state.selected;
          if (state.current >= question.steps.length - 1) {
            return {
              status: "correct",
              message: Renderer.truncate(question.explain || "推理链完整。", 60)
            };
          }
          state.advancePending = true;
          draw();
          return {
            status: "progress",
            message: `第 ${state.current + 1} 步正确，请手动继续下一步。`
          };
        }
      };
    }

    setupTag(question, body) {
      const state = { assignments: {}, openIndex: null };
      const passage = document.createElement("div");
      passage.className = "tag-passage";
      body.appendChild(passage);
      const helper = document.createElement("p");
      helper.className = "question-prompt";
      helper.style.marginTop = "10px";
      helper.textContent = "点击高亮词片，再选择它在该实验中的角色。";
      body.appendChild(helper);

      const draw = () => {
        passage.replaceChildren();
        question.segments.forEach((segment, index) => {
          if (!segment.tag) {
            passage.appendChild(document.createTextNode(segment.t));
            return;
          }
          const fragment = button(segment.t, "tag-fragment", () => {
            state.openIndex = state.openIndex === index ? null : index;
            this.clearInlineNote();
            draw();
          });
          if (state.openIndex === index) fragment.classList.add("is-open");
          if (state.assignments[index]) {
            const assigned = document.createElement("small");
            assigned.style.marginLeft = "4px";
            assigned.style.opacity = ".72";
            assigned.textContent = `〔${state.assignments[index]}〕`;
            fragment.appendChild(assigned);
          }
          passage.appendChild(fragment);
          if (state.openIndex === index) {
            const picker = document.createElement("span");
            picker.className = "tag-picker";
            question.tags.forEach((tagName) => {
              picker.appendChild(button(tagName, `tag-choice${state.assignments[index] === tagName ? " is-selected" : ""}`, () => {
                state.assignments[index] = tagName;
                state.openIndex = null;
                this.clearInlineNote();
                draw();
              }));
            });
            passage.appendChild(picker);
          }
        });
      };
      draw();

      return {
        evaluate() {
          const tagged = question.segments
            .map((segment, index) => ({ segment, index }))
            .filter((entry) => entry.segment.tag);
          if (tagged.some((entry) => !state.assignments[entry.index])) {
            return { status: "incomplete", message: "每个高亮词片都需要选一个标签。" };
          }
          const correct = tagged.every((entry) => state.assignments[entry.index] === entry.segment.tag);
          return {
            status: correct ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }

    setupFindError(question, body) {
      const state = { checked: new Set() };
      const list = document.createElement("div");
      list.className = "error-steps";
      body.appendChild(list);
      const draw = () => {
        list.replaceChildren();
        question.steps.forEach((step, index) => {
          const element = document.createElement("button");
          element.type = "button";
          element.className = `error-step${state.checked.has(index) ? " is-checked" : ""}`;
          const check = document.createElement("span");
          check.className = "check-box";
          check.textContent = "✓";
          const content = document.createElement("span");
          content.className = "option-text";
          Renderer.renderInto(content, step);
          element.appendChild(check);
          element.appendChild(content);
          element.addEventListener("click", () => {
            if (state.checked.has(index)) state.checked.delete(index);
            else state.checked.add(index);
            this.clearInlineNote();
            draw();
          });
          list.appendChild(element);
        });
      };
      draw();

      return {
        evaluate() {
          if (!state.checked.size) return { status: "incomplete", message: "至少勾选一个你认为错误的步骤。" };
          const selected = Array.from(state.checked).sort((a, b) => a - b);
          const expected = question.wrong.slice().sort((a, b) => a - b);
          return {
            status: sameArray(selected, expected) ? "correct" : "wrong",
            message: Renderer.truncate(question.explain, 60)
          };
        }
      };
    }
  }

  const V1Progress = {
    pointRun() {
      return {
        stage: "card",
        questionIndex: 0,
        remedyIndex: 0,
        failedKind: "",
        attempt: {}
      };
    },
    normalize(raw, passedIds) {
      const source = raw && typeof raw === "object" ? raw : {};
      const normalized = {
        currentPointId: String(source.currentPointId || ""),
        points: {},
        srsRecorded: Array.from(new Set(
          (Array.isArray(source.srsRecorded) ? source.srsRecorded : []).filter(Boolean)
        ))
      };
      Object.entries(source.points && typeof source.points === "object" ? source.points : {})
        .forEach(([pointId, run]) => {
          const stage = ["card", "question", "remedy", "done"].includes(run && run.stage)
            ? run.stage
            : "card";
          normalized.points[pointId] = {
            stage,
            questionIndex: Math.max(0, Number(run && run.questionIndex) || 0),
            remedyIndex: Math.max(0, Number(run && run.remedyIndex) || 0),
            failedKind: String(run && run.failedKind || ""),
            attempt: run && run.attempt && typeof run.attempt === "object"
              ? JSON.parse(JSON.stringify(run.attempt))
              : {}
          };
        });
      (Array.isArray(passedIds) ? passedIds : []).forEach((pointId) => {
        if (pointId && !normalized.srsRecorded.includes(pointId)) {
          normalized.srsRecorded.push(pointId);
        }
      });
      return normalized;
    },
    resume(raw, pointId) {
      const normalized = V1Progress.normalize(raw);
      if (!pointId || normalized.currentPointId !== pointId) return null;
      const saved = normalized.points[pointId];
      if (!saved) return null;
      return JSON.parse(JSON.stringify(saved));
    },
    claimCompletion(raw, pointId) {
      const progress = V1Progress.normalize(raw);
      if (!pointId || progress.srsRecorded.includes(pointId)) {
        return { claimed: false, progress };
      }
      progress.srsRecorded.push(pointId);
      return { claimed: true, progress };
    },
    releaseCompletion(raw, pointId) {
      const progress = V1Progress.normalize(raw);
      progress.srsRecorded = progress.srsRecorded.filter((id) => id !== pointId);
      return progress;
    }
  };

  const V2Progress = {
    empty() {
      return {
        currentPointId: "",
        points: {},
        srsRecorded: []
      };
    },
    normalize(raw) {
      const source = raw && typeof raw === "object" ? raw : {};
      const normalized = V2Progress.empty();
      normalized.currentPointId = String(source.currentPointId || "");
      normalized.srsRecorded = Array.from(new Set(
        (Array.isArray(source.srsRecorded) ? source.srsRecorded : []).filter(Boolean)
      ));
      Object.entries(source.points && typeof source.points === "object" ? source.points : {})
        .forEach(([pointId, run]) => {
          const checks = {};
          Object.entries(run && run.checks && typeof run.checks === "object" ? run.checks : {})
            .forEach(([questionId, outcome]) => {
              if (!outcome || !["correct", "wrong"].includes(outcome.status)) return;
              checks[questionId] = {
                status: outcome.status,
                attempts: Math.max(0, Number(outcome.attempts) || 0),
                hadWrong: Boolean(outcome.hadWrong)
              };
            });
          normalized.points[pointId] = {
            stepIndex: Math.max(0, Number(run && run.stepIndex) || 0),
            checks
          };
        });
      return normalized;
    },
    resume(raw, point) {
      const normalized = V2Progress.normalize(raw);
      const pointId = point && point.id || normalized.currentPointId;
      const saved = normalized.points[pointId] || {};
      const stepCount = Math.max(1, (point && point.lesson_steps || []).length);
      return {
        stepIndex: Math.min(stepCount - 1, Math.max(0, Number(saved.stepIndex) || 0)),
        checks: JSON.parse(JSON.stringify(saved.checks || {}))
      };
    },
    advance(run, stepCount) {
      const maxIndex = Math.max(0, Number(stepCount) - 1);
      return {
        ...run,
        checks: { ...(run && run.checks || {}) },
        stepIndex: Math.min(maxIndex, Math.max(0, Number(run && run.stepIndex) || 0) + 1)
      };
    },
    previous(run) {
      return {
        ...run,
        checks: { ...(run && run.checks || {}) },
        stepIndex: Math.max(0, (Number(run && run.stepIndex) || 0) - 1)
      };
    },
    recordCheck(run, questionId, status) {
      if (!questionId || !["correct", "wrong"].includes(status)) return run;
      const checks = { ...(run && run.checks || {}) };
      const previous = checks[questionId] || { status: "", attempts: 0, hadWrong: false };
      if (previous.status === "correct" && status === "correct") {
        return { ...run, checks };
      }
      checks[questionId] = {
        status,
        attempts: Math.max(0, Number(previous.attempts) || 0) + 1,
        hadWrong: Boolean(previous.hadWrong || status === "wrong")
      };
      return { ...run, checks };
    },
    readyToComplete(point, run) {
      const checks = run && run.checks || {};
      return (point && point.lesson_steps || [])
        .filter((step) => step && step.kind === "check")
        .every((step) => checks[step.question_id] && checks[step.question_id].status === "correct");
    },
    claimCompletion(raw, pointId) {
      const progress = V2Progress.normalize(raw);
      if (!pointId || progress.srsRecorded.includes(pointId)) {
        return { claimed: false, progress };
      }
      progress.srsRecorded.push(pointId);
      return { claimed: true, progress };
    }
  };

  BioApp.Engine = Engine;
  BioApp.EngineHelpers = {
    shuffle,
    sameArray,
    TYPE_LABELS,
    V1Progress,
    V2Progress
  };
})();
