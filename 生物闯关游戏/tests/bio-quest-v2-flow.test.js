const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadEngineHelpers() {
  const context = {
    console,
    document: {
      createElement() {
        return {};
      },
      addEventListener() {},
      removeEventListener() {}
    },
    window: {}
  };
  context.window.BioApp = {
    Renderer: {
      renderInto() {},
      renderImage() {},
      truncate(value) {
        return value;
      },
      escapeHtml(value) {
        return String(value);
      }
    },
    SRS: {
      questionKey() {
        return "";
      }
    }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "engine.js"), "utf8");
  vm.runInNewContext(source, context, { filename: "engine.js" });
  return context.window.BioApp.EngineHelpers;
}

function routePoint() {
  return {
    id: "L1-P1",
    lesson_steps: [
      { kind: "teach", text: "第一步", image: "" },
      { kind: "check", question_id: "L1-P1-Q1" },
      { kind: "teach", text: "第三步", image: "" }
    ]
  };
}

test("v2 继续每次只把步骤游标推进一格", () => {
  const { V2Progress } = loadEngineHelpers();
  const first = V2Progress.advance({ stepIndex: 0, checks: {} }, 3);
  const second = V2Progress.advance(first, 3);

  assert.equal(first.stepIndex, 1);
  assert.equal(second.stepIndex, 2);
  assert.equal(V2Progress.advance(second, 3).stepIndex, 2);
  assert.equal(V2Progress.previous(second).stepIndex, 1);
});

test("v2 未答对的 check 阻止完成知识点", () => {
  const { V2Progress } = loadEngineHelpers();
  const point = routePoint();
  const pending = { stepIndex: 2, checks: {} };
  const wrong = V2Progress.recordCheck(pending, "L1-P1-Q1", "wrong");
  const correct = V2Progress.recordCheck(wrong, "L1-P1-Q1", "correct");

  assert.equal(V2Progress.readyToComplete(point, pending), false);
  assert.equal(V2Progress.readyToComplete(point, wrong), false);
  assert.equal(V2Progress.readyToComplete(point, correct), true);
  assert.equal(correct.checks["L1-P1-Q1"].hadWrong, true);
});

test("v2 恢复时回到已保存知识点和步骤，并夹紧越界游标", () => {
  const { V2Progress } = loadEngineHelpers();
  const point = routePoint();
  const raw = {
    currentPointId: "L1-P1",
    points: {
      "L1-P1": { stepIndex: 99, checks: { "L1-P1-Q1": { status: "correct" } } }
    }
  };
  const resumed = V2Progress.resume(raw, point);

  assert.equal(resumed.stepIndex, 2);
  assert.equal(resumed.checks["L1-P1-Q1"].status, "correct");
});

test("v2 同一知识点只在首次完成时写入一次复习排期", () => {
  const { V2Progress } = loadEngineHelpers();
  const raw = V2Progress.empty();
  const first = V2Progress.claimCompletion(raw, "L1-P1");
  const second = V2Progress.claimCompletion(first.progress, "L1-P1");

  assert.equal(first.claimed, true);
  assert.equal(second.claimed, false);
});

test("v1 恢复当前知识点和题目序号，并保留本轮答题状态", () => {
  const { V1Progress } = loadEngineHelpers();
  const raw = {
    currentPointId: "L1-P1",
    points: {
      "L1-P1": {
        stage: "question",
        questionIndex: 1,
        remedyIndex: 0,
        failedKind: "choice",
        attempt: { hadWrong: true, firstTryCorrect: false, lastKind: "choice" }
      }
    },
    srsRecorded: []
  };
  const resumed = V1Progress.resume(raw, "L1-P1");

  assert.equal(resumed.stage, "question");
  assert.equal(resumed.questionIndex, 1);
  assert.equal(resumed.attempt.hadWrong, true);
  assert.equal(V1Progress.resume(raw, "L1-P2"), null);
});

test("v1 同一知识点只声明一次完成，避免恢复后重复排期", () => {
  const { V1Progress } = loadEngineHelpers();
  const first = V1Progress.claimCompletion({}, "L1-P1");
  const second = V1Progress.claimCompletion(first.progress, "L1-P1");
  const seeded = V1Progress.normalize({}, ["L1-P2"]);
  const alreadyPassed = V1Progress.claimCompletion(seeded, "L1-P2");

  assert.equal(first.claimed, true);
  assert.equal(second.claimed, false);
  assert.equal(alreadyPassed.claimed, false);
});
