(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;
  const DB_NAME = "BioQuestDB";
  const DB_VERSION = 1;
  const SUPPORTED_KINDS = new Set([
    "choice",
    "judge",
    "match",
    "classify",
    "order",
    "fill",
    "table",
    "steps",
    "tag",
    "find_error"
  ]);
  const VALID_ROLES = new Set(["learn", "remedy", "review", "final"]);
  const V2_LEVEL_TYPES = new Set([
    "info",
    "concept",
    "structure",
    "process",
    "rule",
    "method",
    "experiment"
  ]);
  const AMBIGUOUS_LATEX_COMMANDS = new Set([
    "bar", "beta", "bf", "binom", "bold", "boldsymbol", "boxed", "begin",
    "frac", "dfrac", "tfrac", "forall",
    "nabla", "ne", "neq", "newline", "nu",
    "rho", "rightarrow", "rightleftharpoons", "right", "rm", "mathbb", "mathbf", "mathrm",
    "tau", "text", "textbf", "textit", "times", "theta", "tilde", "to", "top", "triangle"
  ]);

  let databasePromise = null;

  class DataValidationError extends Error {
    constructor(message, details) {
      super(message);
      this.name = "DataValidationError";
      this.details = details || [];
    }
  }

  function uid(prefix) {
    const random = Math.random().toString(36).slice(2, 8);
    return `${prefix || "id"}-${Date.now().toString(36)}-${random}`;
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("当前浏览器不支持 IndexedDB，无法保存学习资料。"));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        const db = request.result;

        if (!db.objectStoreNames.contains("folders")) {
          db.createObjectStore("folders", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("materials")) {
          const store = db.createObjectStore("materials", { keyPath: "id" });
          store.createIndex("folderId", "folderId", { unique: false });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains("images")) {
          db.createObjectStore("images", { keyPath: "file" });
        }
        if (!db.objectStoreNames.contains("srs")) {
          const store = db.createObjectStore("srs", { keyPath: "key" });
          store.createIndex("materialId", "materialId", { unique: false });
          store.createIndex("dueDate", "dueDate", { unique: false });
          store.createIndex("inWrongBook", "inWrongBook", { unique: false });
        }
        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("fonts")) {
          db.createObjectStore("fonts", { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("打开本地数据库失败。"));
      request.onblocked = () => {
        reject(new Error("数据库升级被另一个页面阻止，请关闭其他 BioQuest 页面后重试。"));
      };
    });
    return databasePromise;
  }

  async function transaction(storeNames, mode, action) {
    const db = await openDatabase();
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode || "readonly");
      const stores = names.map((name) => tx.objectStore(name));
      let result;
      try {
        result = action(stores.length === 1 ? stores[0] : stores, tx);
      } catch (error) {
        try { tx.abort(); } catch (_) { /* no-op */ }
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error("数据库操作失败。"));
      tx.onabort = () => reject(tx.error || new Error("数据库操作已取消。"));
    });
  }

  function requestAsPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  const DB = {
    NAME: DB_NAME,
    VERSION: DB_VERSION,
    open: openDatabase,
    get(storeName, key) {
      return openDatabase().then((db) => {
        return new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const request = tx.objectStore(storeName).get(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      });
    },
    getAll(storeName) {
      return openDatabase().then((db) => {
        return new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const request = tx.objectStore(storeName).getAll();
          request.onsuccess = () => resolve(request.result || []);
          request.onerror = () => reject(request.error);
        });
      });
    },
    put(storeName, value) {
      return openDatabase().then((db) => {
        return new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).put(value);
          tx.oncomplete = () => resolve(value);
          tx.onerror = () => reject(tx.error);
        });
      });
    },
    putMany(storeName, values) {
      return transaction(storeName, "readwrite", (store) => {
        values.forEach((value) => store.put(value));
      });
    },
    delete(storeName, key) {
      return openDatabase().then((db) => {
        return new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).delete(key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        });
      });
    },
    clear(storeName) {
      return openDatabase().then((db) => {
        return new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        });
      });
    },
    async getMaterials() {
      const materials = await this.getAll("materials");
      return materials.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    },
    async saveMaterial(material) {
      material.updatedAt = new Date().toISOString();
      await this.put("materials", material);
      return material;
    },
    async deleteMaterial(id) {
      return this.delete("materials", id);
    },
    async getSetting(key, fallback) {
      const row = await this.get("settings", key);
      return row ? row.value : fallback;
    },
    async setSetting(key, value) {
      await this.put("settings", { key, value });
      return value;
    },
    async getFolders() {
      const folders = await this.getAll("folders");
      return folders.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
    },
    async getSrsForMaterial(materialId) {
      const rows = await this.getAll("srs");
      return rows.filter((row) => row.materialId === materialId);
    },
    async countSrsForMaterial(materialId) {
      return (await this.getSrsForMaterial(materialId)).length;
    },
    async moveMaterial(materialId, folderId) {
      const material = await this.get("materials", materialId);
      if (!material) throw new Error("找不到要移动的资料。");
      material.folderId = folderId || null;
      material.updatedAt = new Date().toISOString();
      await this.put("materials", material);
      return material;
    },
    async getFolderDeletePreview(folderId) {
      const [folders, materials, srs] = await Promise.all([
        this.getAll("folders"),
        this.getAll("materials"),
        this.getAll("srs")
      ]);
      const target = folders.find((folder) => folder.id === folderId);
      if (!target) return { folder: null, folderIds: [], materials: [], srs: [], childFolderCount: 0 };

      const folderIds = [folderId];
      const queue = [folderId];
      while (queue.length) {
        const parentId = queue.shift();
        folders.forEach((folder) => {
          if (folder.parentId === parentId && !folderIds.includes(folder.id)) {
            folderIds.push(folder.id);
            queue.push(folder.id);
          }
        });
      }
      const folderIdSet = new Set(folderIds);
      const targetMaterials = materials.filter((material) => folderIdSet.has(material.folderId));
      const targetMaterialIds = new Set(targetMaterials.map((material) => material.id));
      const targetSrs = srs.filter((row) => targetMaterialIds.has(row.materialId));
      return {
        folder: target,
        folderIds,
        materials: targetMaterials,
        srs: targetSrs,
        childFolderCount: Math.max(0, folderIds.length - 1)
      };
    },
    async deleteFolderTree(folderId) {
      const preview = await this.getFolderDeletePreview(folderId);
      if (!preview.folder) throw new Error("文件夹不存在或已被删除。");
      const folderIds = new Set(preview.folderIds);
      const materialIds = new Set(preview.materials.map((material) => material.id));
      await transaction(["folders", "materials", "srs"], "readwrite", ([folderStore, materialStore, srsStore]) => {
        folderIds.forEach((id) => folderStore.delete(id));
        materialIds.forEach((id) => materialStore.delete(id));
        preview.srs.forEach((row) => srsStore.delete(row.key));
      });
      return {
        childFolders: preview.childFolderCount,
        materials: preview.materials.length,
        srs: preview.srs.length
      };
    },
    async deleteMaterialWithSrs(materialId) {
      const srsRows = await this.getSrsForMaterial(materialId);
      await transaction(["materials", "srs"], "readwrite", ([materialStore, srsStore]) => {
        materialStore.delete(materialId);
        srsRows.forEach((row) => srsStore.delete(row.key));
      });
      return { materials: 1, srs: srsRows.length };
    }
  };

  function stripCodeFence(raw) {
    let text = String(raw == null ? "" : raw).replace(/^\uFEFF/, "").trim();
    text = text.replace(/^```(?:json|JSON)?\s*/i, "");
    text = text.replace(/\s*```\s*$/i, "");
    return text.trim();
  }

  /**
   * 仅处理 JSON 字符串中的反斜杠，避免把 Markdown/LaTeX 的 \frac 修坏。
   * JSON 自身的 \n、\t、\\、"、\/、\b、\f、\r、\uXXXX 保持原样。
   */
  function repairLatexBackslashes(text) {
    let output = "";
    let inString = false;

    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (!inString) {
        output += char;
        if (char === "\"") inString = true;
        continue;
      }

      if (char === "\"") {
        output += char;
        inString = false;
        continue;
      }

      if (char !== "\\") {
        output += char;
        continue;
      }

      const next = text[i + 1];
      if (next == null) {
        output += "\\\\";
        continue;
      }

      if (next === "\\" || next === "\"" || next === "/") {
        output += char + next;
        i += 1;
        continue;
      }

      if (next === "u") {
        const unicodeEscape = text.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(unicodeEscape)) {
          output += char + next;
          continue;
        }
        output += "\\\\";
        continue;
      }

      if (/[bfnrt]/.test(next)) {
        const command = (text.slice(i + 1).match(/^[A-Za-z]+/) || [""])[0];
        if (!AMBIGUOUS_LATEX_COMMANDS.has(command)) {
          output += char + next;
          i += 1;
          continue;
        }
      }

      if (/[A-Za-z_#%&{}]/.test(next)) {
        output += "\\\\";
        continue;
      }

      output += char;
    }

    return output;
  }

  function jsonFailureMessage(raw, error) {
    let position = null;
    const positionMatch = String(error && error.message || "").match(/position\s+(\d+)/i);
    const lineColumnMatch = String(error && error.message || "").match(/line\s+(\d+)\s+column\s+(\d+)/i);
    let line;
    let column;

    if (lineColumnMatch) {
      line = Number(lineColumnMatch[1]);
      column = Number(lineColumnMatch[2]);
      position = Number(lineColumnMatch[1]);
    } else if (positionMatch) {
      position = Number(positionMatch[1]);
      const before = raw.slice(0, position);
      const lines = before.split(/\r?\n/);
      line = lines.length;
      column = lines[lines.length - 1].length + 1;
    }

    const location = line
      ? `第 ${line} 行第 ${column} 列附近`
      : "无法定位的位置";
    const original = error && error.message ? error.message : "JSON 语法无效";
    return `JSON 解析失败（${location}）。请检查逗号、双引号和括号是否完整。原始提示：${original}`;
  }

  function parseJsonDocument(raw) {
    const source = stripCodeFence(raw);
    if (!source) throw new DataValidationError("没有可导入的 JSON 内容。");

    const repaired = repairLatexBackslashes(source);
    try {
      return JSON.parse(repaired);
    } catch (repairedError) {
      // 智能引号只在标准解析失败时才作为 JSON 分隔符修复，
      // 不改动字符串正文中合法出现的“中文引号”。
      const normalizedQuotes = source
        .replace(/[\u201C\u201D]/g, "\"")
        .replace(/[\u2018\u2019]/g, "'");

      try {
        return JSON.parse(repairLatexBackslashes(normalizedQuotes));
      } catch (normalizedError) {
        throw new DataValidationError(jsonFailureMessage(source, repairedError));
      }
    }
  }

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function textOf(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function isV2Data(data) {
    return Boolean(data && data.format === "bio-quest-v2");
  }

  function materialErrorPrefix(data) {
    const title = textOf(data && data.title);
    const id = textOf(data && data.id);
    const descriptor = title && id ? `${title}（${id}）` : (title || id || "未命名资料");
    return `资料「${descriptor}」`;
  }

  function validateQuestion(question, path, errors, options) {
    const config = options || {};
    if (!isPlainObject(question)) {
      errors.push(`${path}不是有效对象`);
      return;
    }

    ["kind", "role", "stem"].forEach((field) => {
      if (question[field] == null || String(question[field]).length === 0) {
        errors.push(`${path}缺少 ${field} 字段`);
      }
    });

    if (question.kind && !SUPPORTED_KINDS.has(question.kind)) {
      errors.push(`${path}的 kind「${question.kind}」不受支持`);
    }
    if (question.role && !VALID_ROLES.has(question.role)) {
      errors.push(`${path}的 role 必须是 learn、remedy、review 或 final`);
    }
    if (config.requireId && !textOf(question.id)) {
      errors.push(`${path}缺少字符串 id 字段`);
    }

    const hasArray = (field, min) => {
      if (!Array.isArray(question[field])) {
        errors.push(`${path}缺少 ${field} 数组`);
        return false;
      }
      if (typeof min === "number" && question[field].length < min) {
        errors.push(`${path}的 ${field} 至少需要 ${min} 项`);
        return false;
      }
      return true;
    };

    switch (question.kind) {
      case "choice": {
        hasArray("options", 2);
        if (!Number.isInteger(question.answer)) {
          errors.push(`${path}缺少 answer 或 answer 不是从 0 开始的整数`);
        } else if (Array.isArray(question.options) && (question.answer < 0 || question.answer >= question.options.length)) {
          errors.push(`${path}的 answer 超出 options 范围`);
        }
        if (question.option_notes != null && !Array.isArray(question.option_notes)) {
          errors.push(`${path}的 option_notes 必须是数组`);
        }
        break;
      }
      case "judge":
        if (typeof question.answer !== "boolean") {
          errors.push(`${path}缺少布尔值 answer 字段`);
        }
        break;
      case "match": {
        if (hasArray("pairs", 1)) {
          question.pairs.forEach((pair, index) => {
            if (!Array.isArray(pair) || pair.length !== 2 || pair.some((item) => typeof item !== "string")) {
              errors.push(`${path}的 pairs 第 ${index + 1} 项必须是 [左项, 右项]`);
            }
          });
        }
        break;
      }
      case "classify": {
        hasArray("buckets", 1);
        if (hasArray("items", 1)) {
          question.items.forEach((item, index) => {
            if (!isPlainObject(item) || typeof item.text !== "string" || typeof item.bucket !== "string") {
              errors.push(`${path}的 items 第 ${index + 1} 项缺少 text 或 bucket`);
            }
          });
        }
        break;
      }
      case "order":
        hasArray("steps", 2);
        break;
      case "fill": {
        hasArray("blanks", 1);
        if (Array.isArray(question.blanks)) {
          question.blanks.forEach((blank, index) => {
            if (!isPlainObject(blank) || typeof blank.answer !== "string" || !Array.isArray(blank.options)) {
              errors.push(`${path}的 blanks 第 ${index + 1} 项缺少 answer 或 options`);
            }
          });
        }
        break;
      }
      case "table": {
        hasArray("headers", 1);
        if (hasArray("rows", 1)) {
          question.rows.forEach((row, rowIndex) => {
            if (!Array.isArray(row)) {
              errors.push(`${path}的 rows 第 ${rowIndex + 1} 项必须是数组`);
              return;
            }
            row.forEach((cell, cellIndex) => {
              if (typeof cell === "string") return;
              if (!isPlainObject(cell) || typeof cell.answer !== "string" || !Array.isArray(cell.options)) {
                errors.push(`${path}的 rows 第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格格式错误`);
              }
            });
          });
        }
        break;
      }
      case "steps": {
        if (![1, 2, 3].includes(question.scaffold)) {
          errors.push(`${path}的 scaffold 必须是 1、2 或 3`);
        }
        if (hasArray("steps", 1)) {
          question.steps.forEach((step, index) => {
            if (!isPlainObject(step) || typeof step.prompt !== "string" || !Array.isArray(step.options)) {
              errors.push(`${path}的 steps 第 ${index + 1} 项缺少 prompt 或 options`);
              return;
            }
            if (!Number.isInteger(step.answer) || step.answer < 0 || step.answer >= step.options.length) {
              errors.push(`${path}的 steps 第 ${index + 1} 项 answer 超出范围`);
            }
          });
        }
        break;
      }
      case "tag": {
        hasArray("tags", 1);
        if (hasArray("segments", 1)) {
          question.segments.forEach((segment, index) => {
            if (!isPlainObject(segment) || typeof segment.t !== "string") {
              errors.push(`${path}的 segments 第 ${index + 1} 项缺少 t 字段`);
            }
          });
        }
        break;
      }
      case "find_error": {
        hasArray("steps", 1);
        if (hasArray("wrong", 1)) {
          question.wrong.forEach((index) => {
            if (!Number.isInteger(index) || index < 0 || index >= (question.steps || []).length) {
              errors.push(`${path}的 wrong 包含无效步骤序号`);
            }
          });
        }
        break;
      }
      default:
        break;
    }

    if (question.related != null && !Array.isArray(question.related)) {
      errors.push(`${path}的 related 必须是数组`);
    }
  }

  function pointLabel(point, fallbackPath) {
    const name = textOf(point && point.name);
    const id = textOf(point && point.id);
    if (!name && !id) return fallbackPath;
    return `知识点「${name || id}」${id && id !== name ? `（${id}）` : ""}`;
  }

  function validatePoint(point, path, errors, format) {
    if (!isPlainObject(point)) {
      errors.push(`${path}不是有效对象`);
      return;
    }
    ["id", "name"].forEach((field) => {
      if (!textOf(point[field])) errors.push(`${path}缺少 ${field} 字段`);
    });
    const effectivePath = pointLabel(point, path);
    const isV2 = format === "bio-quest-v2";
    if (!isV2 && !isPlainObject(point.card)) {
      errors.push(`${effectivePath}缺少 card 对象`);
    } else if (!isV2) {
      ["front", "back", "image"].forEach((field) => {
        if (point.card[field] == null) errors.push(`${effectivePath}的 card 缺少 ${field} 字段`);
      });
    }
    ["hint", "alt_explanation"].forEach((field) => {
      if (point[field] == null) errors.push(`${effectivePath}缺少 ${field} 字段`);
    });
    if (!Array.isArray(point.questions) || point.questions.length === 0) {
      errors.push(`${effectivePath}缺少 questions 数组或题目为空`);
      return;
    }

    const learnedIds = new Set();
    const questionIds = new Set();
    point.questions.forEach((question, questionIndex) => {
      const questionPath = `${effectivePath}第${questionIndex + 1}题`;
      validateQuestion(question, questionPath, errors, { requireId: isV2 });
      if (!isV2 || !isPlainObject(question)) return;
      if (!Object.prototype.hasOwnProperty.call(question, "image")) {
        errors.push(`${questionPath}.image 缺失，无图时写 ""`);
      }
      if (typeof question.explain !== "string") {
        errors.push(`${questionPath}.explain 必须是字符串`);
      }
      const id = textOf(question.id);
      if (!id) return;
      if (questionIds.has(id)) {
        errors.push(`${effectivePath}的题目 id「${id}」重复`);
      }
      questionIds.add(id);
      if (question.role === "learn") learnedIds.add(id);
    });

    if (!isV2) return;
    if (!Array.isArray(point.lesson_steps) || point.lesson_steps.length === 0) {
      errors.push(`${effectivePath}缺少非空 lesson_steps 数组`);
      return;
    }

    const checkedIds = new Set();
    point.lesson_steps.forEach((step, stepIndex) => {
      const stepPath = `${effectivePath}.lesson_steps[${stepIndex}]`;
      if (!isPlainObject(step)) {
        errors.push(`${stepPath}不是有效对象`);
        return;
      }
      if (step.kind === "teach") {
        if (typeof step.text !== "string" || !step.text.trim()) {
          errors.push(`${stepPath}.text 必须是非空字符串`);
        }
        if (typeof step.image !== "string") {
          errors.push(`${stepPath}.image 必须是字符串，无图时写 ""`);
        }
        return;
      }
      if (step.kind === "check") {
        const questionId = textOf(step.question_id);
        if (!questionId) {
          errors.push(`${stepPath}.question_id 必须是非空字符串`);
          return;
        }
        if (checkedIds.has(questionId)) {
          errors.push(`${stepPath}.question_id「${questionId}」在路线中重复出现`);
        }
        checkedIds.add(questionId);
        const referenced = point.questions.find((question) => question.id === questionId);
        if (!referenced) {
          errors.push(`${stepPath}.question_id「${questionId}」找不到本知识点题目`);
        } else if (referenced.role !== "learn") {
          errors.push(`${stepPath}.question_id「${questionId}」必须引用 role:"learn" 的题目`);
        }
        return;
      }
      errors.push(`${stepPath}.kind 必须是 teach 或 check`);
    });

    learnedIds.forEach((questionId) => {
      if (!checkedIds.has(questionId)) {
        errors.push(`${effectivePath}的 learn 题「${questionId}」未在 lesson_steps 中出现`);
      }
    });
  }

  function normalizeData(data) {
    const normalized = JSON.parse(JSON.stringify(data));
    normalized.levels = (normalized.levels || []).map((level) => ({
      ...level,
      points: (level.points || []).map((point) => {
        const base = {
          ...point,
          hint: String(point.hint || ""),
          alt_explanation: String(point.alt_explanation || ""),
          questions: (point.questions || []).map((question) => ({
            ...question,
            image: String(question.image || "").trim(),
            explain: String(question.explain || ""),
            related: Array.isArray(question.related) ? question.related : []
          }))
        };
        if (isV2Data(normalized)) {
          delete base.card;
          base.lesson_steps = (point.lesson_steps || []).map((step) => {
            if (step && step.kind === "teach") {
              return {
                ...step,
                text: String(step.text || ""),
                image: String(step.image || "").trim()
              };
            }
            return { ...step };
          });
          return base;
        }
        return {
          ...base,
          card: {
            front: String(point.card.front || ""),
            back: String(point.card.back || ""),
            image: String(point.card.image || "").trim()
          }
        };
      })
    }));
    normalized.final = (normalized.final || []).map((question) => ({
      ...question,
      image: String(question.image || "").trim(),
      explain: String(question.explain || ""),
      related: Array.isArray(question.related) ? question.related : []
    }));
    normalized.images = (normalized.images || []).map((image) => ({
      file: String(image.file || "").trim(),
      desc: String(image.desc || "")
    }));
    normalized.summary_md = String(normalized.summary_md || "");
    return normalized;
  }

  function collectImageReferenceDetails(data) {
    const details = [];
    const add = (fileValue, path, descValue) => {
      const file = String(fileValue || "").trim();
      if (!file) return;
      details.push({
        file,
        desc: String(descValue || "").trim(),
        path
      });
    };

    ((data && data.levels) || []).forEach((level, levelIndex) => {
      ((level && level.points) || []).forEach((point, pointIndex) => {
        const pointPath = `第${levelIndex + 1}关第${pointIndex + 1}个知识点（${textOf(point && point.id) || "无 ID"}）`;
        if (isV2Data(data)) {
          ((point && point.lesson_steps) || []).forEach((step, stepIndex) => {
            if (step && step.kind === "teach") {
              add(step.image, `${pointPath}.lesson_steps[${stepIndex}].image`);
            }
          });
        } else {
          add(point && point.card && point.card.image, `${pointPath}.card.image`);
        }
        ((point && point.questions) || []).forEach((question, questionIndex) => {
          add(
            question && question.image,
            `${pointPath}.questions[${questionIndex}].image`
          );
        });
      });
    });
    ((data && data.final) || []).forEach((question, questionIndex) => {
      add(question && question.image, `最终关第${questionIndex + 1}题.image`);
    });
    return details;
  }

  function collectImageReferences(data) {
    const images = new Map();
    const add = (fileValue, descValue) => {
      const file = String(fileValue || "").trim();
      if (!file) return;
      const previous = images.get(file) || {};
      const desc = String(descValue || "").trim();
      images.set(file, {
        file,
        desc: desc || previous.desc || ""
      });
    };

    ((data && data.images) || []).forEach((image) => {
      if (image) add(image.file, image.desc);
    });
    collectImageReferenceDetails(data).forEach((reference) => {
      add(reference.file, reference.desc);
    });
    return Array.from(images.values());
  }

  function validateData(data, options) {
    const config = options || {};
    const errors = [];
    if (!isPlainObject(data)) {
      throw new DataValidationError("导入内容必须是一个 JSON 对象。");
    }

    const format = data.format;
    const isV2 = format === "bio-quest-v2";
    if (format !== "bio-quest-v1" && !isV2) {
      errors.push("顶层 format 必须是 bio-quest-v1 或 bio-quest-v2");
    }
    ["id", "title"].forEach((field) => {
      if (!textOf(data[field])) errors.push(`顶层缺少 ${field} 字段`);
    });
    if (!Number.isInteger(data.part) || data.part < 1) {
      errors.push("顶层 part 必须是大于等于 1 的整数");
    }
    if (!Number.isInteger(data.total_parts) || data.total_parts < 1) {
      errors.push("顶层 total_parts 必须是大于等于 1 的整数");
    }
    if (!Array.isArray(data.levels)) {
      errors.push("顶层缺少 levels 数组");
    } else {
      const levelIds = new Set();
      const pointIds = new Set();
      const questionIds = new Set();
      data.levels.forEach((level, levelIndex) => {
        const levelPath = `第${levelIndex + 1}关${level && level.title ? `「${level.title}」` : ""}`;
        if (!isPlainObject(level)) {
          errors.push(`${levelPath}不是有效对象`);
          return;
        }
        ["id", "title", "type", "goal"].forEach((field) => {
          if (!textOf(level[field])) errors.push(`${levelPath}缺少 ${field} 字段`);
        });
        if (isV2 && level.type && !V2_LEVEL_TYPES.has(level.type)) {
          errors.push(`${levelPath}.type「${level.type}」必须是 ${Array.from(V2_LEVEL_TYPES).join("、")} 之一`);
        }
        if (textOf(level.id)) {
          if (levelIds.has(level.id)) errors.push(`${levelPath}.id「${level.id}」重复`);
          levelIds.add(level.id);
        }
        if (!Array.isArray(level.points) || level.points.length === 0) {
          errors.push(`${levelPath}缺少 points 数组或知识点为空`);
        } else {
          level.points.forEach((point, pointIndex) => {
            validatePoint(point, `${levelPath}第${pointIndex + 1}个知识点`, errors, format);
            if (!isV2 || !isPlainObject(point)) return;
            if (textOf(point.id)) {
              if (pointIds.has(point.id)) {
                errors.push(`${pointLabel(point, "知识点")}的 id「${point.id}」在资料中重复`);
              }
              pointIds.add(point.id);
            }
            (point.questions || []).forEach((question) => {
              const id = textOf(question && question.id);
              if (!id) return;
              if (questionIds.has(id)) {
                errors.push(`${pointLabel(point, "知识点")}的题目 id「${id}」在资料中重复`);
              }
              questionIds.add(id);
            });
          });
        }
      });
    }

    if (!Array.isArray(data.final)) {
      errors.push("顶层缺少 final 数组");
    } else {
      data.final.forEach((question, index) => {
        validateQuestion(question, `最终关第${index + 1}题`, errors);
        if (isV2) {
          if (!Object.prototype.hasOwnProperty.call(question || {}, "image")) {
            errors.push(`最终关第${index + 1}题缺少 image 字段`);
          }
          if (typeof (question && question.explain) !== "string") {
            errors.push(`最终关第${index + 1}题.explain 必须是字符串`);
          }
        }
      });
    }
    if (typeof data.summary_md !== "string") {
      errors.push("顶层缺少 summary_md 字符串");
    }
    if (!Array.isArray(data.images)) {
      errors.push("顶层缺少 images 数组");
    } else {
      data.images.forEach((image, index) => {
        if (!isPlainObject(image) || typeof image.file !== "string" || typeof image.desc !== "string") {
          errors.push(`images 第 ${index + 1} 项必须包含 file 和 desc 字符串`);
        }
      });
    }

    if (isV2 && !config.assembled && Number.isInteger(data.part) && Number.isInteger(data.total_parts)
      && data.part < data.total_parts) {
      if (Array.isArray(data.final) && data.final.length) {
        errors.push(`第${data.part}段不是末段，final 必须为 []`);
      }
      if (data.summary_md) {
        errors.push(`第${data.part}段不是末段，summary_md 必须为空字符串`);
      }
      if (Array.isArray(data.images) && data.images.length) {
        errors.push(`第${data.part}段不是末段，images 必须为 []`);
      }
    }
    if (isV2 && !config.assembled && Number.isInteger(data.part) && Number.isInteger(data.total_parts)
      && data.part === data.total_parts && Array.isArray(data.images)) {
      const manifest = new Set();
      data.images.forEach((image, index) => {
        const file = textOf(image && image.file);
        if (!file) return;
        if (manifest.has(file)) {
          errors.push(`顶层 images 第${index + 1}项.file「${file}」重复`);
        }
        manifest.add(file);
      });
      collectImageReferenceDetails(data).forEach((reference) => {
        if (!manifest.has(reference.file)) {
          errors.push(`${reference.path}引用图片「${reference.file}」，但末段顶层 images 未声明该文件`);
        }
      });
    }

    if (errors.length) {
      throw new DataValidationError(
        formatValidationMessage(data, errors),
        errors.map((message) => `${materialErrorPrefix(data)}：${message}`)
      );
    }
    return normalizeData(data);
  }

  function formatValidationMessage(data, errors) {
    const preview = errors.slice(0, 16).map((message, index) => `${index + 1}. ${materialErrorPrefix(data)}：${message}`).join("\n");
    const more = errors.length > 16 ? `\n另有 ${errors.length - 16} 个问题。` : "";
    return `${materialErrorPrefix(data)}校验未通过：\n${preview}${more}`;
  }

  function validateCollectedV2(data, importedParts) {
    const total = Number(data && data.total_parts) || 1;
    const parts = Array.from(new Set((importedParts || [data && data.part])
      .map(Number)
      .filter((part) => Number.isInteger(part) && part > 0)))
      .sort((left, right) => left - right);
    const complete = parts.length === total
      && Array.from({ length: total }, (_, index) => index + 1).every((part) => parts.includes(part));
    const normalized = validateData(
      complete ? { ...data, part: total } : data,
      { assembled: true }
    );
    if (!isV2Data(normalized)) return normalized;
    if (!complete) return normalized;

    const errors = [];
    const manifest = new Map();
    (normalized.images || []).forEach((image, index) => {
      const file = textOf(image && image.file);
      if (!file) return;
      if (manifest.has(file)) {
        errors.push(`顶层 images 第${index + 1}项.file「${file}」重复`);
      }
      manifest.set(file, image);
    });

    const references = collectImageReferenceDetails(normalized);
    references.forEach((reference) => {
      if (!manifest.has(reference.file)) {
        errors.push(`${reference.path}引用图片「${reference.file}」，但顶层 images 未声明该文件`);
      }
    });
    manifest.forEach((image, file) => {
      if (!references.some((reference) => reference.file === file)) {
        errors.push(`顶层 images 中的「${file}」未被任何知识点教学步、题目或最终题引用`);
      }
    });

    if (errors.length) {
      throw new DataValidationError(
        formatValidationMessage(normalized, errors),
        errors.map((message) => `${materialErrorPrefix(normalized)}：${message}`)
      );
    }
    return normalized;
  }

  function newProgress() {
    return {
      passed: [],
      pending: [],
      lastOpenedAt: null,
      lastMode: "learn",
      sessions: 0
    };
  }

  function mergeLevels(existingLevels, incomingLevels) {
    const combined = new Map();
    (existingLevels || []).forEach((level) => combined.set(level.id, JSON.parse(JSON.stringify(level))));

    (incomingLevels || []).forEach((incoming) => {
      const old = combined.get(incoming.id);
      if (!old) {
        combined.set(incoming.id, JSON.parse(JSON.stringify(incoming)));
        return;
      }

      const pointMap = new Map();
      (old.points || []).forEach((point) => pointMap.set(point.id, point));
      (incoming.points || []).forEach((point) => pointMap.set(point.id, JSON.parse(JSON.stringify(point))));
      combined.set(incoming.id, {
        ...old,
        ...incoming,
        points: Array.from(pointMap.values())
      });
    });

    return Array.from(combined.values());
  }

  function mergeImageList(existingImages, incomingImages) {
    const map = new Map();
    (existingImages || []).forEach((image) => map.set(image.file, { ...image }));
    (incomingImages || []).forEach((image) => {
      if (!image.file) return;
      const old = map.get(image.file) || {};
      map.set(image.file, { ...old, ...image });
    });
    return Array.from(map.values());
  }

  function mergeMaterial(existing, incoming) {
    const incomingCopy = normalizeData(incoming);
    if (!existing) {
      const material = {
        id: incomingCopy.id,
        title: incomingCopy.title,
        folderId: null,
        data: incomingCopy,
        progress: newProgress(),
        importedParts: [incomingCopy.part],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      if (isV2Data(incomingCopy)) {
        material.data = validateCollectedV2(material.data, material.importedParts);
      }
      return material;
    }

    const oldData = normalizeData(existing.data);
    if (oldData.format !== incomingCopy.format) {
      throw new DataValidationError(
        `${materialErrorPrefix(existing.data)}与导入资料格式不同，不能合并或覆盖。`
      );
    }
    if (isV2Data(incomingCopy)
      && Number(oldData.total_parts) !== Number(incomingCopy.total_parts)) {
      throw new DataValidationError(
        `${materialErrorPrefix(existing.data)}的 total_parts 为 ${oldData.total_parts}，` +
        `导入分段却为 ${incomingCopy.total_parts}；为避免破坏已有资料，本次未写入。`
      );
    }
    if (isV2Data(incomingCopy)
      && String(oldData.title || "").trim() !== String(incomingCopy.title || "").trim()) {
      throw new DataValidationError(
        `${materialErrorPrefix(existing.data)}的标题与导入分段标题不一致；` +
        "v2 各段必须使用同一标题，本次未写入。"
      );
    }
    const merged = {
      ...oldData,
      ...incomingCopy,
      part: Math.min(
        Number(oldData.part) || incomingCopy.part,
        Number(incomingCopy.part) || oldData.part
      ),
      total_parts: Math.max(Number(oldData.total_parts) || 0, Number(incomingCopy.total_parts) || 0),
      levels: mergeLevels(oldData.levels, incomingCopy.levels),
      final: incomingCopy.final && incomingCopy.final.length ? incomingCopy.final : oldData.final,
      summary_md: incomingCopy.summary_md ? incomingCopy.summary_md : oldData.summary_md,
      images: mergeImageList(oldData.images, incomingCopy.images)
    };
    const importedParts = getImportedParts(existing).concat(incomingCopy.part)
      .filter((part, index, values) => values.indexOf(part) === index)
      .sort((a, b) => a - b);
    if (isV2Data(merged)) {
      merged.images = mergeImageList(oldData.images, incomingCopy.images);
      merged.final = incomingCopy.final && incomingCopy.final.length ? incomingCopy.final : oldData.final;
      merged.summary_md = incomingCopy.summary_md ? incomingCopy.summary_md : oldData.summary_md;
      const validated = validateCollectedV2(merged, importedParts);
      return {
        ...existing,
        title: incomingCopy.title || existing.title,
        data: validated,
        importedParts,
        progress: {
          ...newProgress(),
          ...(existing.progress || {})
        },
        updatedAt: new Date().toISOString()
      };
    }

    return {
      ...existing,
      title: incomingCopy.title || existing.title,
      data: merged,
      importedParts,
      progress: {
        ...newProgress(),
        ...(existing.progress || {})
      },
      updatedAt: new Date().toISOString()
    };
  }

  async function importData(rawData, mode) {
    const data = validateData(rawData);
    const existing = await DB.get("materials", data.id);
    const isNewPart = existing ? !getImportedParts(existing).includes(data.part) : true;
    const material = mergeMaterial(existing, data);
    material.progress.lastMode = mode || "learn";
    material.progress.lastOpenedAt = new Date().toISOString();
    await DB.saveMaterial(material);
    return {
      material,
      merged: Boolean(existing),
      isNewPart
    };
  }

  function getImportedParts(material) {
    if (material && Array.isArray(material.importedParts) && material.importedParts.length) {
      return material.importedParts.map(Number).filter((part) => Number.isInteger(part) && part > 0);
    }
    const part = Number(material && material.data && material.data.part);
    return Number.isInteger(part) && part > 0 ? [part] : [];
  }

  async function importText(rawText, mode) {
    const parsed = parseJsonDocument(rawText);
    return importData(parsed, mode);
  }

  function flattenPoints(data) {
    const points = [];
    (data.levels || []).forEach((level) => {
      (level.points || []).forEach((point) => {
        points.push({ level, point });
      });
    });
    return points;
  }

  async function imageStatus(material) {
    if (!material || !material.data) return { missing: [], available: [], declared: [] };
    const declared = collectImageReferences(material.data);
    const stored = await DB.getAll("images");
    const availableSet = new Set(stored.map((item) => item.file));
    const missing = declared.filter((image) => !availableSet.has(image.file));
    const available = declared.filter((image) => availableSet.has(image.file));
    return { missing, available, declared };
  }

  async function uploadImages(files, material) {
    const declared = new Set(collectImageReferences(material && material.data).map((image) => image.file));
    const results = { saved: [], unmatched: [], skipped: [] };

    for (const file of Array.from(files || [])) {
      if (!declared.has(file.name)) {
        results.unmatched.push(file.name);
        continue;
      }
      if (!/^image\//i.test(file.type)) {
        results.skipped.push(file.name);
        continue;
      }
      await DB.put("images", { file: file.name, blob: file, savedAt: new Date().toISOString() });
      results.saved.push(file.name);
    }
    return results;
  }

  function readFileAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl).split(",");
    const mimeMatch = parts[0].match(/data:([^;]+);base64/);
    const binary = atob(parts[1] || "");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mimeMatch ? mimeMatch[1] : "application/octet-stream" });
  }

  function arrayBufferToBase64(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;
    for (let index = 0; index < bytes.length; index += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary);
  }

  function base64ToArrayBuffer(base64) {
    const binary = atob(base64 || "");
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes.buffer;
  }

  async function exportBackup(options) {
    const config = options || {};
    const includeImages = config.includeImages !== false;
    const [folders, materials, srs, settings, fonts, images] = await Promise.all([
      DB.getAll("folders"),
      DB.getAll("materials"),
      DB.getAll("srs"),
      DB.getAll("settings"),
      DB.getAll("fonts"),
      DB.getAll("images")
    ]);

    const encodedImages = [];
    if (includeImages) {
      for (const image of images) {
        if (!image.blob) continue;
        encodedImages.push({
          file: image.file,
          dataUrl: await readFileAsDataUrl(image.blob)
        });
      }
    }

    const encodedFonts = fonts
      .filter((font) => font && font.buffer)
      .map((font) => ({
        key: font.key,
        name: font.name || "",
        mimeType: font.mimeType || "application/octet-stream",
        dataBase64: arrayBufferToBase64(font.buffer)
      }));

    return {
      format: "bio-quest-backup-v1",
      exportedAt: new Date().toISOString(),
      includeImages,
      folders,
      materials,
      srs,
      settings,
      fonts: encodedFonts,
      images: encodedImages
    };
  }

  async function importBackup(backup) {
    if (!isPlainObject(backup) || backup.format !== "bio-quest-backup-v1") {
      throw new DataValidationError("备份格式不是 bio-quest-backup-v1。");
    }
    const folders = Array.isArray(backup.folders) ? backup.folders : [];
    const materials = Array.isArray(backup.materials) ? backup.materials : [];
    const srs = Array.isArray(backup.srs) ? backup.srs : [];
    const settings = Array.isArray(backup.settings) ? backup.settings : [];
    const fonts = (Array.isArray(backup.fonts) ? backup.fonts : [])
      .filter((font) => font && font.key && font.dataBase64)
      .map((font) => ({
        key: font.key,
        name: font.name || "",
        mimeType: font.mimeType || "application/octet-stream",
        buffer: base64ToArrayBuffer(font.dataBase64),
        updatedAt: new Date().toISOString()
      }));
    const images = (Array.isArray(backup.images) ? backup.images : [])
      .filter((image) => image && image.file && image.dataUrl)
      .map((image) => ({
        file: image.file,
        blob: dataUrlToBlob(image.dataUrl),
        savedAt: new Date().toISOString()
      }));

    await transaction(
      ["folders", "materials", "srs", "settings", "fonts", "images"],
      "readwrite",
      ([folderStore, materialStore, srsStore, settingsStore, fontStore, imageStore]) => {
        folderStore.clear();
        materialStore.clear();
        srsStore.clear();
        settingsStore.clear();
        fontStore.clear();
        imageStore.clear();
        folders.forEach((row) => folderStore.put(row));
        materials.forEach((row) => materialStore.put(row));
        srs.forEach((row) => srsStore.put(row));
        settings.forEach((row) => settingsStore.put(row));
        fonts.forEach((row) => fontStore.put(row));
        images.forEach((row) => imageStore.put(row));
      }
    );
    return {
      folders: folders.length,
      materials: materials.length,
      srs: srs.length,
      settings: settings.length,
      fonts: fonts.length,
      images: images.length
    };
  }

  BioApp.DB = DB;
  BioApp.Data = {
    DataValidationError,
    SUPPORTED_KINDS,
    uid,
    stripCodeFence,
    repairLatexBackslashes,
    parseJsonDocument,
    validateData,
    validateCollectedV2,
    normalizeData,
    mergeMaterial,
    getImportedParts,
    importData,
    importText,
    flattenPoints,
    newProgress
  };
  BioApp.Images = {
    status: imageStatus,
    upload: uploadImages,
    references(material) {
      return collectImageReferences(material && material.data);
    },
    get(file) {
      return DB.get("images", file);
    }
  };
  BioApp.Backup = {
    export: exportBackup,
    import: importBackup,
    arrayBufferToBase64,
    base64ToArrayBuffer
  };
})();
