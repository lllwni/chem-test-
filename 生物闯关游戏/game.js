(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;

  const STORAGE_KEYS = {
    config: "bio_game_config_v1",
    save: "bio_game_save_v1"
  };
  const SAVE_VERSION = 1;
  const CONFIG_VERSION = 1;

  const DEFAULT_CONFIG = {
    version: CONFIG_VERSION,
    currencies: [
      { id: "coin", name: "知识币", icon: "🪙", dropRate: 1, gainOnCorrect: 5, rare: false },
      { id: "shard", name: "灵光碎片", icon: "✨", dropRate: 0.08, gainOnCorrect: 1, rare: true }
    ],
    roles: [
      { id: "yield", name: "产出", perPoint: 0.01, desc: "每点 +1% 全部货币产出" },
      { id: "rare", name: "稀有", perPoint: 0.005, desc: "每点 +0.5% 稀有掉落率" },
      { id: "growth", name: "成长", perPoint: 0.01, desc: "每点 +1% 喂食收益" }
    ],
    attributes: [
      { id: "str", name: "体力", icon: "💪", value: 0, role: "yield" },
      { id: "int", name: "智力", icon: "🧠", value: 0, role: "rare" },
      { id: "mood", name: "心情", icon: "😊", value: 0, role: "growth" }
    ],
    items: [
      { id: "apple", name: "苹果", icon: "🍎", cost: { coin: 5 }, effect: { str: 1 }, consumable: true, unlockLevel: 1 },
      { id: "energy_bar", name: "能量棒", icon: "🍫", cost: { coin: 16 }, effect: { str: 4 }, consumable: true, unlockLevel: 2 },
      { id: "textbook", name: "教科书", icon: "📖", cost: { coin: 20 }, effect: { int: 2 }, consumable: true, unlockLevel: 2 },
      { id: "console", name: "游戏机", icon: "🎮", cost: { coin: 24 }, effect: { mood: 3 }, consumable: true, unlockLevel: 2 },
      { id: "bento", name: "营养餐", icon: "🍱", cost: { coin: 36 }, effect: { str: 12 }, consumable: true, unlockLevel: 4 },
      { id: "lamp", name: "小台灯", icon: "💡", cost: { coin: 100 }, effect: { str: 25 }, consumable: false, unlockLevel: 3 },
      { id: "plant", name: "盆栽", icon: "🪴", cost: { coin: 150 }, effect: { mood: 40 }, consumable: false, unlockLevel: 4 },
      { id: "bookshelf", name: "书架", icon: "📚", cost: { coin: 300 }, effect: { int: 90 }, consumable: false, unlockLevel: 5 },
      { id: "aquarium", name: "鱼缸", icon: "🐟", cost: { coin: 600 }, effect: { str: 200 }, consumable: false, unlockLevel: 7 },
      { id: "star_lamp", name: "星星吊灯", icon: "🌟", cost: { coin: 1200 }, effect: { str: 120, int: 120, mood: 120 }, consumable: false, unlockLevel: 9 }
    ],
    levelBonusPerLevel: 0.10,
    levelThresholds: [0, 10, 25, 50, 90, 150, 240, 380, 600, 1000],
    levelThresholdGrowth: 1.6,
    repeatRewardMult: 0.2,
    dailyRewardCapPerPoint: 3,
    avatarForms: [
      { minLevel: 1, mediaId: null, emoji: "🐣", label: "幼年期" },
      { minLevel: 4, mediaId: null, emoji: "🐥", label: "成长期" },
      { minLevel: 8, mediaId: null, emoji: "🐦", label: "成熟期" }
    ],
    sfx: {
      enabled: true,
      volume: 0.6,
      categories: { correct: true, buy: true, levelup: true, feed: true },
      custom: {}
    }
  };

  const runtime = {
    ready: false,
    persistent: false,
    config: clone(DEFAULT_CONFIG),
    save: null,
    storage: null,
    now: null,
    rng: null,
    listeners: new Set()
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function isObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function nonNegative(value, fallback) {
    const number = finiteNumber(value, fallback);
    return number >= 0 ? number : fallback;
  }

  function nonNegativeInteger(value, fallback) {
    return Math.max(0, Math.floor(nonNegative(value, fallback)));
  }

  function clamp(value, min, max, fallback) {
    const number = finiteNumber(value, fallback);
    return Math.min(max, Math.max(min, number));
  }

  function nonEmptyString(value, fallback) {
    const text = typeof value === "string" ? value.trim() : "";
    return text || fallback;
  }

  function uniqueId(value) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    return String(value).trim();
  }

  function sanitizeCurrencies(source, defaults) {
    if (!Array.isArray(source)) return clone(defaults);
    const result = [];
    const seen = new Set();
    source.forEach((entry) => {
      if (!isObject(entry)) return;
      const id = uniqueId(entry.id);
      if (!id || seen.has(id)) return;
      const fallback = defaults.find((item) => item.id === id) || {};
      seen.add(id);
      result.push({
        id,
        name: nonEmptyString(entry.name, fallback.name || id),
        icon: nonEmptyString(entry.icon, fallback.icon || "❔"),
        dropRate: clamp(entry.dropRate, 0, 1, fallback.dropRate == null ? 0 : fallback.dropRate),
        gainOnCorrect: nonNegative(
          entry.gainOnCorrect,
          fallback.gainOnCorrect == null ? 0 : fallback.gainOnCorrect
        ),
        rare: typeof entry.rare === "boolean" ? entry.rare : Boolean(fallback.rare)
      });
    });
    if (!result.length) return clone(defaults);
    if (!result.some((currency) => !currency.rare)) {
      const fallback = defaults.find((currency) => !currency.rare);
      if (fallback && !result.some((currency) => currency.id === fallback.id)) {
        result.unshift(clone(fallback));
      } else {
        return clone(defaults);
      }
    }
    return result;
  }

  function sanitizeRoles(source, defaults) {
    if (!Array.isArray(source)) return clone(defaults);
    const result = [];
    const seen = new Set();
    source.forEach((entry) => {
      if (!isObject(entry)) return;
      const id = uniqueId(entry.id);
      if (!id || seen.has(id)) return;
      const fallback = defaults.find((item) => item.id === id) || {};
      seen.add(id);
      result.push({
        id,
        name: nonEmptyString(entry.name, fallback.name || id),
        perPoint: nonNegative(entry.perPoint, fallback.perPoint == null ? 0 : fallback.perPoint),
        desc: typeof entry.desc === "string" ? entry.desc : (fallback.desc || "")
      });
    });
    return result.length ? result : clone(defaults);
  }

  function sanitizeAttributes(source, roles, defaults) {
    if (!Array.isArray(source)) return clone(defaults);
    const roleIds = new Set(roles.map((role) => role.id));
    const result = [];
    const seen = new Set();
    source.forEach((entry) => {
      if (!isObject(entry)) return;
      const id = uniqueId(entry.id);
      if (!id || seen.has(id)) return;
      const fallback = defaults.find((item) => item.id === id) || {};
      const role = uniqueId(entry.role);
      seen.add(id);
      result.push({
        id,
        name: nonEmptyString(entry.name, fallback.name || id),
        icon: nonEmptyString(entry.icon, fallback.icon || "❔"),
        value: nonNegative(entry.value, fallback.value == null ? 0 : fallback.value),
        role: roleIds.has(role) ? role : (roleIds.has(fallback.role) ? fallback.role : roles[0].id)
      });
    });
    return result.length ? result : clone(defaults);
  }

  function sanitizeAmountMap(source, allowedIds, fallbackMap) {
    const result = {};
    if (!isObject(source)) return isObject(fallbackMap) ? clone(fallbackMap) : result;
    Object.keys(source).forEach((rawId) => {
      const id = uniqueId(rawId);
      if (!id || (allowedIds && !allowedIds.has(id))) return;
      const fallback = isObject(fallbackMap) && fallbackMap[id] != null
        ? fallbackMap[id]
        : 0;
      result[id] = nonNegative(source[rawId], fallback);
    });
    return result;
  }

  function sanitizeItems(source, attributes, defaults) {
    if (!Array.isArray(source)) return clone(defaults);
    const attributeIds = new Set(attributes.map((attribute) => attribute.id));
    const result = [];
    const seen = new Set();
    source.forEach((entry) => {
      if (!isObject(entry)) return;
      const id = uniqueId(entry.id);
      if (!id || seen.has(id)) return;
      const fallback = defaults.find((item) => item.id === id) || {};
      seen.add(id);
      result.push({
        id,
        name: nonEmptyString(entry.name, fallback.name || id),
        icon: nonEmptyString(entry.icon, fallback.icon || "❔"),
        cost: sanitizeAmountMap(entry.cost, null, fallback.cost),
        effect: sanitizeAmountMap(entry.effect, attributeIds, fallback.effect),
        consumable: typeof entry.consumable === "boolean"
          ? entry.consumable
          : Boolean(fallback.consumable),
        unlockLevel: Math.max(1, Math.floor(nonNegative(entry.unlockLevel, fallback.unlockLevel || 1)))
      });
    });
    return result.length || (Array.isArray(source) && source.length === 0) ? result : clone(defaults);
  }

  function sanitizeThresholds(source, defaults) {
    if (!Array.isArray(source) || !source.length) return clone(defaults);
    const result = source.map((value) => nonNegative(value, NaN));
    if (result.some((value) => !Number.isFinite(value))) return clone(defaults);
    if (result[0] !== 0) return clone(defaults);
    for (let index = 1; index < result.length; index += 1) {
      if (result[index] <= result[index - 1]) return clone(defaults);
    }
    return result;
  }

  function sanitizeAvatarForms(source, defaults) {
    if (!Array.isArray(source)) return clone(defaults);
    const result = source
      .filter(isObject)
      .map((entry) => ({
        minLevel: Math.max(1, Math.floor(nonNegative(entry.minLevel, 1))),
        mediaId: entry.mediaId == null || entry.mediaId === ""
          ? null
          : (typeof entry.mediaId === "string" ? entry.mediaId : null),
        emoji: nonEmptyString(entry.emoji, "🐣"),
        label: nonEmptyString(entry.label, "阶段")
      }))
      .sort((left, right) => left.minLevel - right.minLevel);
    return result.length ? result : clone(defaults);
  }

  function sanitizeSfx(source) {
    const defaults = DEFAULT_CONFIG.sfx;
    const input = isObject(source) ? source : {};
    const categories = isObject(input.categories) ? input.categories : {};
    const custom = {};
    if (isObject(input.custom)) {
      Object.entries(input.custom).forEach(([key, value]) => {
        const id = uniqueId(key);
        const mediaId = uniqueId(value);
        if (id && mediaId) custom[id] = mediaId;
      });
    }
    return {
      enabled: typeof input.enabled === "boolean" ? input.enabled : defaults.enabled,
      volume: clamp(input.volume, 0, 1, defaults.volume),
      categories: {
        correct: typeof categories.correct === "boolean" ? categories.correct : defaults.categories.correct,
        buy: typeof categories.buy === "boolean" ? categories.buy : defaults.categories.buy,
        levelup: typeof categories.levelup === "boolean" ? categories.levelup : defaults.categories.levelup,
        feed: typeof categories.feed === "boolean" ? categories.feed : defaults.categories.feed
      },
      custom
    };
  }

  function migrateConfig(raw) {
    const source = isObject(raw) ? raw : {};
    const config = clone(DEFAULT_CONFIG);
    config.version = CONFIG_VERSION;
    config.currencies = sanitizeCurrencies(source.currencies, DEFAULT_CONFIG.currencies);
    config.roles = sanitizeRoles(source.roles, DEFAULT_CONFIG.roles);
    config.attributes = sanitizeAttributes(source.attributes, config.roles, DEFAULT_CONFIG.attributes);
    config.items = sanitizeItems(source.items, config.attributes, DEFAULT_CONFIG.items);
    config.levelBonusPerLevel = nonNegative(
      source.levelBonusPerLevel,
      DEFAULT_CONFIG.levelBonusPerLevel
    );
    config.levelThresholds = sanitizeThresholds(
      source.levelThresholds,
      DEFAULT_CONFIG.levelThresholds
    );
    config.levelThresholdGrowth = finiteNumber(
      source.levelThresholdGrowth,
      DEFAULT_CONFIG.levelThresholdGrowth
    ) > 1
      ? finiteNumber(source.levelThresholdGrowth, DEFAULT_CONFIG.levelThresholdGrowth)
      : DEFAULT_CONFIG.levelThresholdGrowth;
    config.repeatRewardMult = nonNegative(
      source.repeatRewardMult,
      DEFAULT_CONFIG.repeatRewardMult
    );
    config.dailyRewardCapPerPoint = Math.floor(nonNegative(
      source.dailyRewardCapPerPoint,
      DEFAULT_CONFIG.dailyRewardCapPerPoint
    ));
    config.avatarForms = sanitizeAvatarForms(source.avatarForms, DEFAULT_CONFIG.avatarForms);
    config.sfx = sanitizeSfx(source.sfx);
    return config;
  }

  function validateConfig(input) {
    const source = isObject(input) ? input : {};
    const config = migrateConfig(source);
    const errors = [];
    const checkIdRows = (field, label) => {
      if (!Array.isArray(source[field])) return;
      const seen = new Set();
      source[field].forEach((row, index) => {
        const id = isObject(row) ? uniqueId(row.id) : "";
        if (!id) errors.push(`${label}第 ${index + 1} 项缺少 ID`);
        else if (seen.has(id)) errors.push(`${label} ID 重复：${id}`);
        else seen.add(id);
      });
    };
    const requireArray = (field, label) => {
      if (source[field] !== undefined && !Array.isArray(source[field])) {
        errors.push(`${label}必须是数组。`);
        return false;
      }
      return Array.isArray(source[field]);
    };
    const finiteAtLeast = (value, minimum, message) => {
      const number = Number(value);
      if (!Number.isFinite(number) || number < minimum) errors.push(message);
    };

    const rawCurrencies = requireArray("currencies", "货币") ? source.currencies : null;
    const rawRoles = requireArray("roles", "职能") ? source.roles : null;
    const rawAttributes = requireArray("attributes", "属性") ? source.attributes : null;
    const rawItems = requireArray("items", "商品") ? source.items : null;
    checkIdRows("currencies", "货币");
    checkIdRows("roles", "职能");
    checkIdRows("attributes", "属性");
    checkIdRows("items", "商品");

    const currencyRows = rawCurrencies || config.currencies;
    if (rawCurrencies && !rawCurrencies.some((currency) => isObject(currency) && currency.rare === false)) {
      errors.push("至少需要一种非稀有货币。");
    }
    currencyRows.forEach((currency, index) => {
      if (!isObject(currency)) {
        if (rawCurrencies) errors.push(`货币第 ${index + 1} 项格式无效。`);
        return;
      }
      const name = typeof currency.name === "string" ? currency.name.trim() : "";
      if (!name) errors.push(`货币第 ${index + 1} 项名称不能为空。`);
      finiteAtLeast(currency.dropRate, 0, `${name || "货币"}的掉落率不能为负。`);
      if (Number(currency.dropRate) > 1) {
        errors.push(`${name || "货币"}的掉落率必须在 0–100% 之间。`);
      }
      finiteAtLeast(currency.gainOnCorrect, 0, `${name || "货币"}的获得量不能为负。`);
    });

    const roleRows = rawRoles || config.roles;
    const roleIds = new Set(roleRows.filter(isObject).map((role) => uniqueId(role.id)).filter(Boolean));
    roleRows.forEach((role, index) => {
      if (!isObject(role)) {
        if (rawRoles) errors.push(`职能第 ${index + 1} 项格式无效。`);
        return;
      }
      const name = typeof role.name === "string" ? role.name.trim() : "";
      if (!name) errors.push(`职能第 ${index + 1} 项名称不能为空。`);
      finiteAtLeast(role.perPoint, 0, `${name || "职能"}的每点加成不能为负。`);
    });

    const attributeRows = rawAttributes || config.attributes;
    attributeRows.forEach((attribute, index) => {
      if (!isObject(attribute)) {
        if (rawAttributes) errors.push(`属性第 ${index + 1} 项格式无效。`);
        return;
      }
      const name = typeof attribute.name === "string" ? attribute.name.trim() : "";
      if (!name) errors.push(`属性第 ${index + 1} 项名称不能为空。`);
      finiteAtLeast(attribute.value, 0, `${name || "属性"}的初始值不能为负。`);
      if (!roleIds.has(uniqueId(attribute.role))) {
        errors.push(`${name || "属性"}引用了不存在的职能。`);
      }
    });

    const attributeIds = new Set(
      attributeRows.filter(isObject).map((attribute) => uniqueId(attribute.id)).filter(Boolean)
    );
    const itemRows = rawItems || config.items;
    itemRows.forEach((item, index) => {
      if (!isObject(item)) {
        if (rawItems) errors.push(`商品第 ${index + 1} 项格式无效。`);
        return;
      }
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!name) errors.push(`商品第 ${index + 1} 项名称不能为空。`);
      if (!Number.isFinite(Number(item.unlockLevel)) || Number(item.unlockLevel) < 1) {
        errors.push(`${name || "商品"}的解锁等级至少为 1。`);
      }
      if (!isObject(item.effect)) {
        errors.push(`${name || "商品"}的效果必须是属性数值映射。`);
      } else {
        Object.entries(item.effect).forEach(([attributeId, amount]) => {
          if (!attributeIds.has(uniqueId(attributeId))) {
            errors.push(`${name || "商品"}的效果引用了不存在的属性：${attributeId}`);
          }
          finiteAtLeast(amount, 0, `${name || "商品"}的效果数值不能为负。`);
        });
      }
      if (!isObject(item.cost)) {
        errors.push(`${name || "商品"}的价格必须是货币数值映射。`);
      } else {
        Object.entries(item.cost).forEach(([currencyId, amount]) => {
          if (!String(currencyId || "").trim()) {
            errors.push(`${name || "商品"}的价格货币 ID 不能为空。`);
          }
          finiteAtLeast(amount, 0, `${name || "商品"}的价格不能为负。`);
        });
      }
    });

    if (source.levelBonusPerLevel !== undefined) {
      finiteAtLeast(source.levelBonusPerLevel, 0, "每级加成不能为负。");
    }
    if (source.levelThresholdGrowth !== undefined) {
      const growth = Number(source.levelThresholdGrowth);
      if (!Number.isFinite(growth) || growth <= 1) errors.push("超表增长倍率必须大于 1。");
    }
    if (source.repeatRewardMult !== undefined) {
      finiteAtLeast(source.repeatRewardMult, 0, "重复奖励倍率不能为负。");
    }
    if (source.dailyRewardCapPerPoint !== undefined) {
      const cap = Number(source.dailyRewardCapPerPoint);
      if (!Number.isFinite(cap) || cap < 0 || !Number.isInteger(cap)) {
        errors.push("每日奖励次数上限必须是非负整数。");
      }
    }
    if (source.levelThresholds !== undefined) {
      if (!Array.isArray(source.levelThresholds) || !source.levelThresholds.length) {
        errors.push("等级阈值必须是非空数组。");
      } else {
        const thresholds = source.levelThresholds.map(Number);
        if (thresholds.some((value) => !Number.isFinite(value) || value < 0)) {
          errors.push("等级阈值必须是非负数字。");
        } else if (thresholds[0] !== 0) {
          errors.push("等级阈值必须从 0 开始。");
        } else {
          for (let index = 1; index < thresholds.length; index += 1) {
            if (thresholds[index] <= thresholds[index - 1]) {
              errors.push("等级阈值必须严格递增。");
              break;
            }
          }
        }
      }
    }
    return {
      ok: errors.length === 0,
      errors: Array.from(new Set(errors)),
      config
    };
  }

  function dayKey(value) {
    const date = value instanceof Date ? value : new Date(value == null ? Date.now() : value);
    const safe = Number.isNaN(date.getTime()) ? new Date() : date;
    const pad = (part) => String(part).padStart(2, "0");
    return `${safe.getFullYear()}-${pad(safe.getMonth() + 1)}-${pad(safe.getDate())}`;
  }

  function normalizedNow(options) {
    const raw = options && options.now;
    if (raw == null) return Date.now();
    const value = raw instanceof Date
      ? raw.getTime()
      : (typeof raw === "number" ? raw : Date.parse(raw));
    return Number.isFinite(value) ? value : Date.now();
  }

  function thresholdsUpTo(config, level) {
    const thresholds = config.levelThresholds.slice();
    const growth = config.levelThresholdGrowth;
    while (thresholds.length < Math.max(1, level)) {
      const previous = thresholds[thresholds.length - 1];
      thresholds.push(Math.max(previous + 1, Math.round(previous * growth)));
    }
    return thresholds;
  }

  function attributeTotal(config, attributes) {
    return config.attributes.reduce((sum, attribute) => {
      return sum + nonNegative(attributes && attributes[attribute.id], 0);
    }, 0);
  }

  function calculateLevel(configInput, attributes) {
    const config = configInput && Array.isArray(configInput.levelThresholds)
      ? configInput
      : DEFAULT_CONFIG;
    const total = attributeTotal(config, attributes || {});
    let growth = config.levelThresholdGrowth > 1 ? config.levelThresholdGrowth : 1.6;
    const thresholds = config.levelThresholds.slice();
    while (true) {
      let matched = 0;
      for (let index = 0; index < thresholds.length; index += 1) {
        if (total >= thresholds[index]) matched = index + 1;
        else break;
      }
      if (matched < thresholds.length) return Math.max(1, matched);
      const previous = thresholds[thresholds.length - 1];
      const next = Math.max(previous + 1, Math.round(previous * growth));
      thresholds.push(next);
    }
  }

  function levelProgress(configInput, save) {
    const config = configInput && Array.isArray(configInput.levelThresholds)
      ? configInput
      : DEFAULT_CONFIG;
    const level = Math.max(1, Math.floor(nonNegative(save && save.level, 1)));
    const thresholds = thresholdsUpTo(config, level + 1);
    const total = attributeTotal(config, save && save.attributes);
    const currentThreshold = thresholds[level - 1];
    const nextThreshold = thresholds[level];
    const span = Math.max(1, nextThreshold - currentThreshold);
    return {
      level,
      total,
      currentThreshold,
      nextThreshold,
      nextLevel: level + 1,
      pointsToNext: Math.max(0, Math.ceil(nextThreshold - total)),
      percent: Math.min(100, Math.max(0, ((total - currentThreshold) / span) * 100))
    };
  }

  function createDefaultSave(configInput) {
    const config = configInput && Array.isArray(configInput.currencies)
      ? configInput
      : DEFAULT_CONFIG;
    const attributes = {};
    config.attributes.forEach((attribute) => {
      attributes[attribute.id] = nonNegative(attribute.value, 0);
    });
    const wallet = {};
    const totalEarned = {};
    config.currencies.forEach((currency) => {
      wallet[currency.id] = 0;
      totalEarned[currency.id] = 0;
    });
    return {
      version: SAVE_VERSION,
      wallet,
      attributes,
      level: calculateLevel(config, attributes),
      inventory: {},
      furniture: {},
      stats: {
        totalCorrect: 0,
        totalPlayed: 0,
        totalEarned,
        firstPlayedAt: null,
        playDays: 0,
        lastPlayDay: ""
      },
      knowledge: {}
    };
  }

  function safeTimestamp(value) {
    if (value == null || value === "") return null;
    const number = typeof value === "number" ? value : Date.parse(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function migrateSave(raw, configInput) {
    const config = configInput && Array.isArray(configInput.currencies)
      ? configInput
      : DEFAULT_CONFIG;
    const source = isObject(raw) ? raw : {};
    const base = createDefaultSave(config);
    const wallet = { ...base.wallet };
    if (isObject(source.wallet)) {
      Object.entries(source.wallet).forEach(([id, value]) => {
        const key = uniqueId(id);
        if (key && Number.isFinite(Number(value))) wallet[key] = nonNegativeInteger(value, 0);
      });
    }
    const attributes = { ...base.attributes };
    if (isObject(source.attributes)) {
      Object.entries(source.attributes).forEach(([id, value]) => {
        const key = uniqueId(id);
        if (key && Number.isFinite(Number(value))) attributes[key] = nonNegative(value, 0);
      });
    }
    const inventory = {};
    if (isObject(source.inventory)) {
      Object.entries(source.inventory).forEach(([id, value]) => {
        const key = uniqueId(id);
        const count = nonNegativeInteger(value, 0);
        if (key && count > 0) inventory[key] = count;
      });
    }
    const furniture = {};
    if (isObject(source.furniture)) {
      Object.entries(source.furniture).forEach(([id, value]) => {
        const key = uniqueId(id);
        if (key && value === true) furniture[key] = true;
      });
    }
    const statsSource = isObject(source.stats) ? source.stats : {};
    const totalEarned = { ...base.stats.totalEarned };
    if (isObject(statsSource.totalEarned)) {
      Object.entries(statsSource.totalEarned).forEach(([id, value]) => {
        const key = uniqueId(id);
        if (key && Number.isFinite(Number(value))) totalEarned[key] = nonNegativeInteger(value, 0);
      });
    }
    const stats = {
      totalCorrect: nonNegativeInteger(statsSource.totalCorrect, 0),
      totalPlayed: nonNegativeInteger(statsSource.totalPlayed, 0),
      totalEarned,
      firstPlayedAt: safeTimestamp(statsSource.firstPlayedAt),
      playDays: nonNegativeInteger(statsSource.playDays, 0),
      lastPlayDay: /^\d{4}-\d{2}-\d{2}$/.test(String(statsSource.lastPlayDay || ""))
        ? String(statsSource.lastPlayDay)
        : ""
    };
    const knowledge = {};
    if (isObject(source.knowledge)) {
      Object.entries(source.knowledge).forEach(([rawKey, rawRecord]) => {
        const key = String(rawKey || "").trim();
        if (!key || !isObject(rawRecord)) return;
        knowledge[key] = {
          read: Boolean(rawRecord.read),
          correct: nonNegativeInteger(rawRecord.correct, 0),
          wrong: nonNegativeInteger(rawRecord.wrong, 0),
          firstCorrectAt: safeTimestamp(rawRecord.firstCorrectAt),
          lastAt: safeTimestamp(rawRecord.lastAt),
          rewardCountToday: nonNegativeInteger(rawRecord.rewardCountToday, 0),
          dayKey: /^\d{4}-\d{2}-\d{2}$/.test(String(rawRecord.dayKey || ""))
            ? String(rawRecord.dayKey)
            : ""
        };
      });
    }
    const computed = calculateLevel(config, attributes);
    const storedLevel = Math.max(1, Math.floor(nonNegative(source.level, 1)));
    return {
      version: SAVE_VERSION,
      wallet,
      attributes,
      level: Math.max(computed, storedLevel),
      inventory,
      furniture,
      stats,
      knowledge
    };
  }

  function recomputeLevel(configInput, save) {
    const config = configInput && Array.isArray(configInput.currencies)
      ? configInput
      : DEFAULT_CONFIG;
    const next = migrateSave(save, config);
    next.level = Math.max(next.level, calculateLevel(config, next.attributes));
    return next;
  }

  function knowledgeRecord(save, key) {
    if (!save.knowledge[key]) {
      save.knowledge[key] = {
        read: false,
        correct: 0,
        wrong: 0,
        firstCorrectAt: null,
        lastAt: null,
        rewardCountToday: 0,
        dayKey: ""
      };
    }
    return save.knowledge[key];
  }

  function knowledgeKeyForEvent(event) {
    if (!event || !event.materialId) return "";
    const materialId = String(event.materialId);
    const isFinal = event.finalIndex != null || event.mode === "final" || event.source === "final";
    if (isFinal) {
      const discriminator = event.questionId != null && String(event.questionId).trim()
        ? String(event.questionId)
        : String(event.finalIndex == null ? "unknown" : event.finalIndex);
      return `${materialId}::final::${discriminator}`;
    }
    if (event.pointId == null || String(event.pointId).trim() === "") return "";
    return `${materialId}::${event.pointId}`;
  }

  function roleBonus(config, attributes, roleId) {
    return config.attributes.reduce((sum, attribute) => {
      if (attribute.role !== roleId) return sum;
      const role = config.roles.find((entry) => entry.id === roleId);
      if (!role) return sum;
      const value = nonNegative(attributes && attributes[attribute.id], 0);
      return sum + value * role.perPoint;
    }, 0);
  }

  function randomFraction(rng) {
    let value;
    try {
      value = Number(rng());
    } catch (_) {
      value = 0;
    }
    if (!Number.isFinite(value)) value = 0;
    return Math.min(0.999999999, Math.max(0, value));
  }

  function applyAnswer(configInput, saveInput, event, options) {
    const config = configInput && Array.isArray(configInput.currencies)
      ? configInput
      : DEFAULT_CONFIG;
    const save = migrateSave(saveInput, config);
    const emptyReward = {
      entries: [],
      amountByCurrency: {},
      totalCount: 0,
      capped: false,
      repeatMult: 1
    };
    if (!event || typeof event !== "object") {
      return {
        save,
        reward: emptyReward,
        leveledUp: false,
        previousLevel: save.level,
        newLevel: save.level
      };
    }

    const now = normalizedNow(options);
    const today = dayKey(now);
    const stats = save.stats;
    if (stats.firstPlayedAt == null) stats.firstPlayedAt = now;
    if (stats.lastPlayDay !== today) {
      stats.lastPlayDay = today;
      stats.playDays += 1;
    }
    stats.totalPlayed += 1;

    const key = knowledgeKeyForEvent(event);
    const record = key ? knowledgeRecord(save, key) : null;
    if (!event.correct) {
      if (record) record.wrong += 1;
      return {
        save,
        reward: emptyReward,
        leveledUp: false,
        previousLevel: save.level,
        newLevel: save.level
      };
    }

    stats.totalCorrect += 1;
    if (!record) {
      return {
        save,
        reward: emptyReward,
        leveledUp: false,
        previousLevel: save.level,
        newLevel: save.level
      };
    }
    record.correct += 1;
    record.lastAt = now;
    if (record.dayKey !== today) {
      record.dayKey = today;
      record.rewardCountToday = 0;
    }
    const repeatMult = record.firstCorrectAt == null ? 1 : config.repeatRewardMult;
    if (record.firstCorrectAt == null) record.firstCorrectAt = now;

    const levelMult = 1 + config.levelBonusPerLevel * (save.level - 1);
    const roleMult = 1 + roleBonus(config, save.attributes, "yield");
    const rareBonus = roleBonus(config, save.attributes, "rare");
    const capped = record.rewardCountToday >= config.dailyRewardCapPerPoint;
    const reward = {
      entries: [],
      amountByCurrency: {},
      totalCount: 0,
      capped,
      repeatMult
    };
    if (capped) {
      return {
        save,
        reward,
        leveledUp: false,
        previousLevel: save.level,
        newLevel: save.level
      };
    }

    const rng = options && typeof options.rng === "function" ? options.rng : Math.random;
    config.currencies.forEach((currency) => {
      const hitRate = Math.min(1, Math.max(0, currency.dropRate + (currency.rare ? rareBonus : 0)));
      if (hitRate <= 0) return;
      if (hitRate < 1 && randomFraction(rng) >= hitRate) return;
      const rawAmount = currency.gainOnCorrect * levelMult * roleMult * repeatMult;
      const amount = Math.max(0, Math.round(rawAmount));
      if (amount <= 0) return;
      reward.amountByCurrency[currency.id] = (reward.amountByCurrency[currency.id] || 0) + amount;
      reward.entries.push({
        currencyId: currency.id,
        amount,
        rare: Boolean(currency.rare)
      });
      save.wallet[currency.id] = nonNegativeInteger(save.wallet[currency.id], 0) + amount;
      if (!isObject(save.stats.totalEarned)) save.stats.totalEarned = {};
      save.stats.totalEarned[currency.id] =
        nonNegativeInteger(save.stats.totalEarned[currency.id], 0) + amount;
    });

    if (reward.entries.length) {
      reward.totalCount = reward.entries.reduce((sum, entry) => sum + entry.amount, 0);
      record.rewardCountToday += 1;
    }
    return {
      save,
      reward,
      leveledUp: false,
      previousLevel: save.level,
      newLevel: save.level
    };
  }

  function applyRead(configInput, saveInput, event) {
    const config = configInput && Array.isArray(configInput.currencies)
      ? configInput
      : DEFAULT_CONFIG;
    const save = migrateSave(saveInput, config);
    const key = knowledgeKeyForEvent(event);
    if (!key) return { save, changed: false };
    const record = knowledgeRecord(save, key);
    if (record.read) return { save, changed: false };
    record.read = true;
    return { save, changed: true };
  }

  function previewFeed(configInput, saveInput, itemId) {
    const config = configInput && Array.isArray(configInput.items)
      ? configInput
      : DEFAULT_CONFIG;
    const save = migrateSave(saveInput, config);
    const item = config.items.find((entry) => entry.id === itemId && entry.consumable);
    if (!item) return null;
    const growthBonus = roleBonus(config, save.attributes, "growth");
    const effects = {};
    Object.entries(item.effect || {}).forEach(([attributeId, delta]) => {
      const actual = Math.max(0, Math.round(nonNegative(delta, 0) * (1 + growthBonus)));
      if (actual > 0) effects[attributeId] = actual;
    });
    return {
      itemId: item.id,
      growthBonus,
      effects
    };
  }

  function applyFeed(configInput, saveInput, itemId, count) {
    const config = configInput && Array.isArray(configInput.items)
      ? configInput
      : DEFAULT_CONFIG;
    const save = migrateSave(saveInput, config);
    const item = config.items.find((entry) => entry.id === itemId && entry.consumable);
    const requested = Math.floor(nonNegative(count, 0));
    if (!item) return { ok: false, code: "missing", save };
    if (requested <= 0) return { ok: false, code: "invalid_count", save };
    const available = nonNegativeInteger(save.inventory[itemId], 0);
    if (available < requested) {
      return { ok: false, code: "inventory", save, available, requested };
    }
    const previousLevel = save.level;
    const totals = {};
    for (let unit = 0; unit < requested; unit += 1) {
      const growthBonus = roleBonus(config, save.attributes, "growth");
      Object.entries(item.effect || {}).forEach(([attributeId, delta]) => {
        const actual = Math.max(0, Math.round(nonNegative(delta, 0) * (1 + growthBonus)));
        if (!actual) return;
        save.attributes[attributeId] = nonNegative(save.attributes[attributeId], 0) + actual;
        totals[attributeId] = (totals[attributeId] || 0) + actual;
      });
    }
    const remaining = available - requested;
    if (remaining > 0) save.inventory[itemId] = remaining;
    else delete save.inventory[itemId];
    const next = recomputeLevel(config, save);
    return {
      ok: true,
      save: next,
      itemId,
      count: requested,
      effects: totals,
      totalDelta: Object.values(totals).reduce((sum, value) => sum + value, 0),
      previousLevel,
      newLevel: next.level,
      leveledUp: next.level > previousLevel
    };
  }

  function itemPurchaseState(configInput, saveInput, itemId) {
    const config = configInput && Array.isArray(configInput.items)
      ? configInput
      : DEFAULT_CONFIG;
    const save = migrateSave(saveInput, config);
    const item = config.items.find((entry) => entry.id === itemId);
    if (!item) return { available: false, code: "missing", shortfalls: [] };
    if (!item.consumable && save.furniture[item.id]) {
      return { available: false, code: "owned", shortfalls: [] };
    }
    if (save.level < item.unlockLevel) {
      return { available: false, code: "locked", unlockLevel: item.unlockLevel, shortfalls: [] };
    }
    const shortfalls = Object.entries(item.cost || {})
      .map(([currencyId, cost]) => {
        const missing = Math.max(0, Math.ceil(nonNegative(cost, 0)) -
          nonNegativeInteger(save.wallet[currencyId], 0));
        return { currencyId, amount: missing };
      })
      .filter((entry) => entry.amount > 0);
    if (shortfalls.length) {
      return { available: false, code: "insufficient", shortfalls };
    }
    return { available: true, code: "available", shortfalls: [] };
  }

  function purchaseItem(configInput, saveInput, itemId) {
    const config = configInput && Array.isArray(configInput.items)
      ? configInput
      : DEFAULT_CONFIG;
    const save = migrateSave(saveInput, config);
    const item = config.items.find((entry) => entry.id === itemId);
    const state = itemPurchaseState(config, save, itemId);
    if (!item) return { ok: false, code: "missing", save };
    if (!state.available) {
      const result = { ok: false, code: state.code, save };
      if (state.shortfalls) result.shortfalls = state.shortfalls;
      if (state.unlockLevel) result.unlockLevel = state.unlockLevel;
      return result;
    }
    const previousLevel = save.level;
    Object.entries(item.cost || {}).forEach(([currencyId, cost]) => {
      save.wallet[currencyId] = Math.max(
        0,
        nonNegativeInteger(save.wallet[currencyId], 0) - Math.max(0, Math.ceil(cost))
      );
    });
    if (item.consumable) {
      save.inventory[item.id] = nonNegativeInteger(save.inventory[item.id], 0) + 1;
    } else {
      save.furniture[item.id] = true;
      Object.entries(item.effect || {}).forEach(([attributeId, delta]) => {
        save.attributes[attributeId] =
          nonNegative(save.attributes[attributeId], 0) + nonNegative(delta, 0);
      });
    }
    const next = recomputeLevel(config, save);
    return {
      ok: true,
      save: next,
      itemId: item.id,
      consumable: item.consumable,
      previousLevel,
      newLevel: next.level,
      leveledUp: next.level > previousLevel
    };
  }

  function avatarFormFor(configInput, saveInput) {
    const config = configInput && Array.isArray(configInput.avatarForms)
      ? configInput
      : DEFAULT_CONFIG;
    const level = Math.max(1, Math.floor(nonNegative(saveInput && saveInput.level, 1)));
    const forms = config.avatarForms.slice().sort((left, right) => left.minLevel - right.minLevel);
    const eligible = forms.filter((form) => form.minLevel <= level);
    return eligible[eligible.length - 1] || forms[0] || {
      minLevel: 1,
      mediaId: null,
      emoji: "🐣",
      label: "幼年期"
    };
  }

  function storageGet(storage, key) {
    try {
      return storage && typeof storage.getItem === "function" ? storage.getItem(key) : null;
    } catch (error) {
      console.warn("养成存储读取失败，将使用内存存档。", error);
      return undefined;
    }
  }

  function storageSet(storage, key, value) {
    try {
      if (!storage || typeof storage.setItem !== "function") return false;
      storage.setItem(key, value);
      return true;
    } catch (error) {
      console.warn("养成存储写入失败，将使用内存存档。", error);
      return false;
    }
  }

  function backupCorruptSave(storage, raw, now) {
    if (!storage || raw == null) return;
    const stamp = now instanceof Date ? now.getTime() : finiteNumber(now, Date.now());
    storageSet(storage, `${STORAGE_KEYS.save}_corrupt_${stamp}`, raw);
  }

  function browserStorage() {
    try {
      if (typeof window === "undefined" || !window.localStorage) return null;
      const storage = window.localStorage;
      const probe = "__bio_game_storage_probe__";
      storage.setItem(probe, "1");
      storage.removeItem(probe);
      return storage;
    } catch (_) {
      return null;
    }
  }

  function parseStoredJson(text) {
    if (text == null || text === "") return { ok: true, missing: true, value: null };
    try {
      return { ok: true, missing: false, value: JSON.parse(text) };
    } catch (error) {
      return { ok: false, error, value: null };
    }
  }

  function init(options) {
    const settings = isObject(options) ? options : {};
    const injectedStorage = Object.prototype.hasOwnProperty.call(settings, "storage");
    let storage = injectedStorage ? settings.storage : browserStorage();
    let persistent = Boolean(storage);
    const nowForBackup = settings.now ? settings.now() : Date.now();
    let config = clone(DEFAULT_CONFIG);
    let save = null;

    try {
      if (persistent) {
        const configRead = storageGet(storage, STORAGE_KEYS.config);
        if (configRead === undefined) {
          storage = null;
          persistent = false;
        } else if (configRead != null && configRead !== "") {
          const parsedConfig = parseStoredJson(configRead);
          if (parsedConfig.ok) {
            config = migrateConfig(parsedConfig.value);
          } else {
            console.warn("养成配置损坏，已回退为默认配置。", parsedConfig.error);
            config = clone(DEFAULT_CONFIG);
          }
        }
      }
      if (!storage || !persistent) {
        config = migrateConfig(settings.config || clone(DEFAULT_CONFIG));
        save = migrateSave(settings.save || null, config);
      } else {
        const saveRead = storageGet(storage, STORAGE_KEYS.save);
        if (saveRead === undefined) {
          storage = null;
          persistent = false;
          save = migrateSave(settings.save || null, config);
        } else if (saveRead == null || saveRead === "") {
          save = migrateSave(null, config);
        } else {
          const parsedSave = parseStoredJson(saveRead);
          if (parsedSave.ok) {
            save = migrateSave(parsedSave.value, config);
          } else {
            console.warn("养成存档损坏，已备份原文并新建存档。", parsedSave.error);
            backupCorruptSave(storage, saveRead, nowForBackup);
            save = migrateSave(null, config);
          }
        }
      }

      if (persistent && storage) {
        const saveText = JSON.stringify(save);
        const configText = JSON.stringify(config);
        if (!storageSet(storage, STORAGE_KEYS.save, saveText) ||
          !storageSet(storage, STORAGE_KEYS.config, configText)) {
          storage = null;
          persistent = false;
        }
      }

      runtime.ready = true;
      runtime.persistent = persistent;
      runtime.config = config;
      runtime.save = save;
      runtime.storage = storage;
      runtime.now = typeof settings.now === "function" ? settings.now : null;
      runtime.rng = typeof settings.rng === "function" ? settings.rng : null;
      return {
        ready: true,
        persistent: runtime.persistent,
        config: clone(runtime.config),
        save: clone(runtime.save)
      };
    } catch (error) {
      console.warn("养成模块初始化失败，已禁用养成功能。", error);
      runtime.ready = false;
      runtime.persistent = false;
      runtime.storage = null;
      return { ready: false, persistent: false };
    }
  }

  function persistRuntimeSave() {
    if (!runtime.ready || !runtime.save) return false;
    if (!runtime.storage || !runtime.persistent) return false;
    const wrote = storageSet(runtime.storage, STORAGE_KEYS.save, JSON.stringify(runtime.save));
    if (!wrote) {
      runtime.persistent = false;
      runtime.storage = null;
    }
    return wrote;
  }

  function emitChange(change) {
    runtime.listeners.forEach((listener) => {
      try {
        listener(change);
      } catch (error) {
        console.warn("养成界面刷新失败。", error);
      }
    });
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return function () {};
    runtime.listeners.add(listener);
    return function () {
      runtime.listeners.delete(listener);
    };
  }

  function runtimeNowValue() {
    return runtime.now ? runtime.now() : Date.now();
  }

  function runtimeRngValue() {
    return runtime.rng ? runtime.rng() : Math.random();
  }

  function recordAnswer(event) {
    if (!runtime.ready || !runtime.save) return null;
    const result = applyAnswer(runtime.config, runtime.save, event, {
      now: runtimeNowValue(),
      rng: runtimeRngValue
    });
    runtime.save = result.save;
    persistRuntimeSave();
    const change = {
      type: "answer",
      result,
      reward: result.reward,
      leveledUp: false,
      persistent: runtime.persistent
    };
    emitChange(change);
    return result;
  }

  function recordRead(event) {
    if (!runtime.ready || !runtime.save) return null;
    const result = applyRead(runtime.config, runtime.save, event);
    if (!result.changed) return result;
    runtime.save = result.save;
    persistRuntimeSave();
    emitChange({ type: "read", result, persistent: runtime.persistent });
    return result;
  }

  function buyItem(itemId) {
    if (!runtime.ready || !runtime.save) return { ok: false, code: "disabled" };
    const result = purchaseItem(runtime.config, runtime.save, itemId);
    if (!result.ok) return result;
    runtime.save = result.save;
    persistRuntimeSave();
    emitChange({
      type: "buy",
      result,
      leveledUp: result.leveledUp,
      persistent: runtime.persistent
    });
    return result;
  }

  function feedItem(itemId, count) {
    if (!runtime.ready || !runtime.save) return { ok: false, code: "disabled" };
    const result = applyFeed(runtime.config, runtime.save, itemId, count);
    if (!result.ok) return result;
    runtime.save = result.save;
    persistRuntimeSave();
    emitChange({
      type: "feed",
      result,
      leveledUp: result.leveledUp,
      persistent: runtime.persistent
    });
    return result;
  }

  function feedAll() {
    if (!runtime.ready || !runtime.save) return { ok: false, code: "disabled" };
    let nextSave = migrateSave(runtime.save, runtime.config);
    const previousLevel = nextSave.level;
    const totals = {};
    let totalCount = 0;
    runtime.config.items.forEach((item) => {
      if (!item.consumable) return;
      const count = nonNegativeInteger(nextSave.inventory[item.id], 0);
      if (!count) return;
      const result = applyFeed(runtime.config, nextSave, item.id, count);
      if (!result.ok) return;
      nextSave = result.save;
      totalCount += result.count;
      Object.entries(result.effects || {}).forEach(([attributeId, value]) => {
        totals[attributeId] = (totals[attributeId] || 0) + value;
      });
    });
    const result = {
      ok: totalCount > 0,
      code: totalCount > 0 ? "" : "empty",
      save: nextSave,
      count: totalCount,
      effects: totals,
      totalDelta: Object.values(totals).reduce((sum, value) => sum + value, 0),
      previousLevel,
      newLevel: nextSave.level,
      leveledUp: nextSave.level > previousLevel
    };
    if (!result.ok) return result;
    runtime.save = nextSave;
    persistRuntimeSave();
    emitChange({
      type: "feed_all",
      result,
      leveledUp: result.leveledUp,
      persistent: runtime.persistent
    });
    return result;
  }

  function getSnapshot() {
    if (!runtime.ready) return null;
    return {
      config: clone(runtime.config),
      save: clone(runtime.save),
      persistent: runtime.persistent
    };
  }

  BioApp.Game = {
    STORAGE_KEYS,
    DEFAULT_CONFIG: clone(DEFAULT_CONFIG),
    clone,
    migrateConfig,
    validateConfig,
    createDefaultSave,
    migrateSave,
    dayKey,
    calculateLevel,
    levelProgress,
    recomputeLevel,
    roleBonus,
    knowledgeKeyForEvent,
    applyAnswer,
    applyRead,
    previewFeed,
    applyFeed,
    itemPurchaseState,
    purchaseItem,
    avatarFormFor,
    init,
    isAvailable() {
      return runtime.ready;
    },
    isPersistent() {
      return runtime.persistent;
    },
    getConfig() {
      return runtime.ready ? clone(runtime.config) : null;
    },
    getSave() {
      return runtime.ready ? clone(runtime.save) : null;
    },
    getSnapshot,
    subscribe,
    recordAnswer,
    recordRead,
    buyItem,
    feedItem,
    feedAll,
    _parseStoredJson: parseStoredJson,
    _backupCorruptSave: backupCorruptSave
  };
})();
