(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;
  const DB = BioApp.DB;

  const DAY_MS = 24 * 60 * 60 * 1000;
  const DEFAULT_EASE = 2.5;
  const MIN_EASE = 1.3;
  const MAX_EASE = 3.0;

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function dayKey(date) {
    const value = date instanceof Date ? date : new Date(date || Date.now());
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }

  function parseDay(value) {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function addDays(days, from) {
    const base = from instanceof Date ? new Date(from) : (parseDay(from) || new Date());
    const shifted = new Date(base.getFullYear(), base.getMonth(), base.getDate() + Math.max(0, Number(days) || 0), 12, 0, 0, 0);
    return dayKey(shifted);
  }

  function today() {
    return dayKey(new Date());
  }

  function srsKey(materialId, pointId) {
    return `${materialId}::${pointId}`;
  }

  function normalizeRecord(record, materialId, pointId) {
    const source = record || {};
    return {
      key: source.key || srsKey(materialId, pointId),
      materialId: materialId || source.materialId,
      pointId: pointId || source.pointId,
      interval: Math.max(1, Number(source.interval) || 1),
      ease: Math.min(MAX_EASE, Math.max(MIN_EASE, Number(source.ease) || DEFAULT_EASE)),
      dueDate: parseDay(source.dueDate) ? source.dueDate : today(),
      reps: Math.max(0, Number(source.reps) || 0),
      lapses: Math.max(0, Number(source.lapses) || 0),
      lastKind: source.lastKind || "",
      lastQuestionId: source.lastQuestionId || "",
      lastRating: source.lastRating || "",
      everWrong: Boolean(source.everWrong),
      inWrongBook: Boolean(source.inWrongBook),
      totalLapses: Math.max(Number(source.totalLapses) || Number(source.lapses) || 0, Number(source.lapses) || 0),
      updatedAt: source.updatedAt || "",
      lastReviewedAt: source.lastReviewedAt || ""
    };
  }

  function isDue(record, date) {
    return Boolean(record && record.dueDate && record.dueDate <= (date || today()));
  }

  function isWrongRecord(record) {
    return Boolean(record && (record.inWrongBook === true || Number(record.lapses) >= 2));
  }

  function buildBaseRecord(materialId, pointId) {
    return {
      key: srsKey(materialId, pointId),
      materialId,
      pointId,
      interval: 1,
      ease: DEFAULT_EASE,
      dueDate: today(),
      reps: 0,
      lapses: 0,
      lastKind: "",
      lastQuestionId: "",
      lastRating: "",
      everWrong: false,
      inWrongBook: false,
      totalLapses: 0,
      updatedAt: "",
      lastReviewedAt: ""
    };
  }

  function roundEase(value) {
    return Math.round(Math.min(MAX_EASE, Math.max(MIN_EASE, value)) * 100) / 100;
  }

  function ratingFor(outcome) {
    if (outcome.skipped || outcome.again || (outcome.hadWrong && !outcome.remedyPassed)) return "Again";
    if (outcome.remedyPassed || outcome.usedHint || outcome.usedAlt || outcome.hadWrong || !outcome.firstTryCorrect) return "Hard";
    return "Good";
  }

  /**
   * 纯函数形式的排期计算，便于验证算法并供 engine 使用。
   */
  function calculateNext(previous, options) {
    const opts = options || {};
    const rating = ["Good", "Hard", "Again"].includes(opts.rating) ? opts.rating : "Again";
    const mode = opts.mode === "review" ? "review" : "learn";
    const initialDue = opts.date || today();
    const record = normalizeRecord(previous, opts.materialId, opts.pointId);
    const oldInterval = Math.max(1, Number(record.interval) || 1);
    const oldEase = record.ease || DEFAULT_EASE;
    let reps = record.reps;
    let lapses = record.lapses;
    let totalLapses = record.totalLapses || lapses;
    let interval = oldInterval;
    let ease = oldEase;
    let inWrongBook = record.inWrongBook;

    if (rating === "Good") {
      ease = roundEase(oldEase + 0.1);
      if (reps <= 0) interval = mode === "review" ? 4 : 1;
      else if (reps === 1) interval = 3;
      else interval = Math.max(1, Math.round(oldInterval * ease));
      reps += 1;
      if (opts.wrongBookMode && opts.firstTryCorrect && !opts.usedHint && !opts.usedAlt) {
        inWrongBook = false;
        lapses = 0;
      }
    } else if (rating === "Hard") {
      ease = roundEase(oldEase - 0.15);
      interval = Math.max(1, Math.round(oldInterval * 1.2));
      reps += 1;
    } else {
      ease = roundEase(oldEase - 0.2);
      interval = 1;
      reps = 0;
      lapses += 1;
      totalLapses += 1;
      inWrongBook = true;
    }

    return {
      ...record,
      interval,
      ease,
      dueDate: addDays(interval, initialDue),
      reps,
      lapses,
      totalLapses,
      lastKind: opts.kind || record.lastKind,
      lastQuestionId: opts.questionId || record.lastQuestionId,
      lastRating: rating,
      everWrong: record.everWrong || rating === "Again" || Boolean(opts.hadWrong),
      inWrongBook,
      updatedAt: new Date().toISOString(),
      lastReviewedAt: initialDue
    };
  }

  async function get(materialId, pointId) {
    return DB.get("srs", srsKey(materialId, pointId));
  }

  async function getAll() {
    const rows = await DB.getAll("srs");
    return rows.map((row) => normalizeRecord(row, row.materialId, row.pointId));
  }

  async function save(record) {
    const normalized = normalizeRecord(record, record.materialId, record.pointId);
    await DB.put("srs", normalized);
    return normalized;
  }

  async function rate(options) {
    const materialId = options.materialId;
    const pointId = options.pointId;
    if (!materialId || !pointId) throw new Error("SRS 排期缺少资料或知识点 ID。");
    const previous = await get(materialId, pointId);
    const next = calculateNext(previous, {
      ...options,
      materialId,
      pointId
    });
    await save(next);
    return next;
  }

  async function listDue(materialIds) {
    const allowed = materialIds ? new Set(materialIds) : null;
    const date = today();
    const rows = await getAll();
    return rows
      .filter((row) => isDue(row, date) && (!allowed || allowed.has(row.materialId)))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.materialId.localeCompare(b.materialId) || a.pointId.localeCompare(b.pointId));
  }

  async function dueCountByMaterial(materials) {
    const allowed = new Set((materials || []).map((material) => material.id));
    const rows = await listDue(Array.from(allowed));
    const counts = new Map();
    allowed.forEach((id) => counts.set(id, 0));
    rows.forEach((row) => counts.set(row.materialId, (counts.get(row.materialId) || 0) + 1));
    return counts;
  }

  async function todayCount(materials) {
    return (await listDue((materials || []).map((material) => material.id))).length;
  }

  async function wrongItems(materials) {
    const materialMap = new Map((materials || []).map((material) => [material.id, material]));
    const rows = await getAll();
    return rows
      .filter(isWrongRecord)
      .map((row) => {
        const material = materialMap.get(row.materialId);
        if (!material) return null;
        const found = flattenMaterialPoint(material, row.pointId);
        if (!found) return null;
        return { record: row, material, ...found };
      })
      .filter(Boolean)
      .sort((a, b) => a.material.title.localeCompare(b.material.title, "zh-CN") || a.point.name.localeCompare(b.point.name, "zh-CN"));
  }

  async function markWrongBook(materialId, pointId, enabled) {
    const existing = await get(materialId, pointId) || buildBaseRecord(materialId, pointId);
    existing.inWrongBook = Boolean(enabled);
    if (!enabled) {
      existing.lapses = 0;
    }
    existing.updatedAt = new Date().toISOString();
    await save(existing);
    return existing;
  }

  function flattenMaterialPoint(material, pointId) {
    const levels = material && material.data && material.data.levels || [];
    for (let levelIndex = 0; levelIndex < levels.length; levelIndex += 1) {
      const level = levels[levelIndex];
      const pointIndex = (level.points || []).findIndex((point) => point.id === pointId);
      if (pointIndex !== -1) {
        return {
          level,
          levelIndex,
          point: level.points[pointIndex],
          pointIndex
        };
      }
    }
    return null;
  }

  function chooseReviewQuestion(point, lastKind, lastQuestionId) {
    const allQuestions = (point && point.questions || []).filter((question) => question.role !== "final" && question.role !== "remedy");
    const questions = allQuestions.length
      ? allQuestions
      : (point && point.questions || []).filter((question) => question.role !== "final");
    if (!questions.length) return null;
    const differentKind = questions.filter((question) => question.kind !== lastKind);
    const questionKey = (question) => question.id || `${question.kind}::${String(question.stem || "").slice(0, 160)}`;
    const avoidLast = (pool) => {
      const fresh = pool.filter((question) => questionKey(question) !== lastQuestionId);
      return fresh.length ? fresh : pool;
    };
    const pool = differentKind.length ? differentKind : avoidLast(questions);
    return pool[Math.floor(Math.random() * pool.length)] || questions[0];
  }

  async function reviewItemsForMaterials(materials) {
    const dueRows = await listDue((materials || []).map((material) => material.id));
    const materialMap = new Map((materials || []).map((material) => [material.id, material]));
    return dueRows.map((record) => {
      const material = materialMap.get(record.materialId);
      const found = material ? flattenMaterialPoint(material, record.pointId) : null;
      return material && found ? { record, material, ...found } : null;
    }).filter(Boolean);
  }

  async function sessionSummary(materialIds) {
    const rows = await getAll();
    const allowed = materialIds ? new Set(materialIds) : null;
    const scoped = rows.filter((row) => !allowed || allowed.has(row.materialId));
    return {
      total: scoped.length,
      due: scoped.filter((row) => isDue(row)).length,
      wrongBook: scoped.filter(isWrongRecord).length,
      learned: scoped.filter((row) => row.reps > 0).length
    };
  }

  BioApp.SRS = {
    dayKey,
    addDays,
    today,
    srsKey,
    normalizeRecord,
    isDue,
    isWrongRecord,
    calculateNext,
    ratingFor,
    get,
    getAll,
    save,
    rate,
    listDue,
    dueCountByMaterial,
    todayCount,
    wrongItems,
    markWrongBook,
    flattenMaterialPoint,
    chooseReviewQuestion,
    questionKey(question) {
      return question && (question.id || `${question.kind}::${String(question.stem || "").slice(0, 160)}`);
    },
    reviewItemsForMaterials,
    sessionSummary,
    DEFAULT_EASE,
    MIN_EASE,
    MAX_EASE
  };
})();
