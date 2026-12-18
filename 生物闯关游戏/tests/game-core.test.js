const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadGame() {
  const context = {
    console: {
      ...console,
      warn() {}
    },
    Date,
    Math,
    Set,
    Map,
    window: {}
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "game.js"), "utf8");
  vm.runInNewContext(source, context, { filename: "game.js" });
  return context.window.BioApp.Game;
}

function answerEvent(overrides) {
  return {
    materialId: "material-1",
    pointId: "point-1",
    questionId: "q-1",
    finalIndex: null,
    mode: "learn",
    source: "v1",
    correct: true,
    ...(overrides || {})
  };
}

function atLocal(year, month, day, hour) {
  return new Date(year, month - 1, day, hour || 10, 0, 0, 0).getTime();
}

test("首次答对全额奖励，重复衰减，每日第四次为 0 且跨日重置", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({});
  let save = Game.createDefaultSave(config);
  const firstTime = atLocal(2026, 1, 1, 10);
  const nextDay = atLocal(2026, 1, 2, 10);

  const first = Game.applyAnswer(config, save, answerEvent(), { now: firstTime, rng: () => 0.99 });
  assert.equal(first.reward.amountByCurrency.coin, 5);
  assert.equal(first.save.knowledge["material-1::point-1"].firstCorrectAt, firstTime);
  save = first.save;

  const second = Game.applyAnswer(config, save, answerEvent(), { now: firstTime + 1, rng: () => 0.99 });
  assert.equal(second.reward.repeatMult, 0.2);
  assert.equal(second.reward.amountByCurrency.coin, 1);
  save = second.save;

  const third = Game.applyAnswer(config, save, answerEvent(), { now: firstTime + 2, rng: () => 0.99 });
  assert.equal(third.reward.amountByCurrency.coin, 1);
  save = third.save;
  assert.equal(save.knowledge["material-1::point-1"].rewardCountToday, 3);

  const fourth = Game.applyAnswer(config, save, answerEvent(), { now: firstTime + 3, rng: () => 0.99 });
  assert.equal(fourth.reward.capped, true);
  assert.equal(fourth.reward.amountByCurrency.coin || 0, 0);
  assert.equal(fourth.save.wallet.coin, 7);
  assert.equal(fourth.save.knowledge["material-1::point-1"].correct, 4);
  assert.equal(fourth.save.knowledge["material-1::point-1"].lastAt, firstTime + 3);
  save = fourth.save;

  const reset = Game.applyAnswer(config, save, answerEvent(), { now: nextDay, rng: () => 0.99 });
  assert.equal(reset.reward.capped, false);
  assert.equal(reset.reward.amountByCurrency.coin, 1);
  assert.equal(reset.save.knowledge["material-1::point-1"].rewardCountToday, 1);
  assert.equal(reset.save.knowledge["material-1::point-1"].dayKey, Game.dayKey(nextDay));
});

test("稀有掉率叠加智力加成并在 100% 封顶", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({});
  const base = Game.createDefaultSave(config);

  const saveWithIntelligence = plain(base);
  saveWithIntelligence.attributes.int = 20;
  const nearThreshold = 0.08 + 20 * 0.005 - 0.001;
  const hit = Game.applyAnswer(config, saveWithIntelligence, answerEvent(), {
    now: atLocal(2026, 2, 1),
    rng: () => nearThreshold
  });
  assert.equal(hit.reward.amountByCurrency.shard, 1);

  const miss = Game.applyAnswer(config, Game.createDefaultSave(config), answerEvent({
    materialId: "material-2"
  }), {
    now: atLocal(2026, 2, 1),
    rng: () => 0.5
  });
  assert.equal(miss.reward.amountByCurrency.shard || 0, 0);

  const cappedConfig = Game.migrateConfig({ levelBonusPerLevel: 0 });
  const guaranteedSave = plain(base);
  guaranteedSave.attributes.int = 200;
  const guaranteed = Game.applyAnswer(cappedConfig, guaranteedSave, answerEvent({
    materialId: "material-3"
  }), {
    now: atLocal(2026, 2, 1),
    rng: () => 0.999999
  });
  assert.equal(guaranteed.reward.amountByCurrency.shard, 1);
});

test("等级倍率与产出倍率按加算计算并正确四舍五入，0 奖励不占每日次数", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({});
  const save = Game.createDefaultSave(config);
  save.level = 5;
  save.attributes.str = 15;
  const result = Game.applyAnswer(config, save, answerEvent(), {
    now: atLocal(2026, 3, 1),
    rng: () => 0.99
  });
  // 5 × (1 + 0.10 × 4) × (1 + 15 × 0.01) = 8.05
  assert.equal(result.reward.amountByCurrency.coin, 8);

  const zeroConfig = Game.migrateConfig({
    currencies: [
      { id: "coin", name: "知识币", icon: "🪙", dropRate: 1, gainOnCorrect: 0.1, rare: false }
    ],
    items: []
  });
  const zero = Game.applyAnswer(zeroConfig, Game.createDefaultSave(zeroConfig), answerEvent(), {
    now: atLocal(2026, 3, 2),
    rng: () => 0
  });
  assert.deepEqual(plain(zero.reward.entries), []);
  assert.equal(zero.save.knowledge["material-1::point-1"].rewardCountToday, 0);
});

test("喂养使用本次喂养前的属性，批量喂养逐次结算", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({
    items: [
      {
        id: "potion",
        name: "成长试剂",
        icon: "🧪",
        cost: { coin: 1 },
        effect: { mood: 10, str: 1 },
        consumable: true,
        unlockLevel: 1
      }
    ]
  });
  const save = Game.createDefaultSave(config);
  save.attributes.mood = 20;
  save.attributes.str = 2;
  save.inventory.potion = 2;

  const preview = Game.previewFeed(config, save, "potion");
  assert.deepEqual(plain(preview.effects), { mood: 12, str: 1 });

  const result = Game.applyFeed(config, save, "potion", 2);
  assert.equal(result.ok, true);
  // 第一次心情 +12，使成长加成从 20% 变为 32%；第二次再逐次计算。
  assert.deepEqual(plain(result.effects), { mood: 25, str: 2 });
  assert.equal(result.save.attributes.mood, 45);
  assert.equal(result.save.attributes.str, 4);
  assert.equal(result.save.inventory.potion, undefined);
  assert.equal(save.inventory.potion, 2, "纯计算不应修改原存档");
});

test("购买校验余额、解锁、重复家具和多货币，并以一次结果原子更新", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({
    currencies: [
      { id: "coin", name: "知识币", icon: "🪙", dropRate: 1, gainOnCorrect: 5, rare: false },
      { id: "shard", name: "灵光碎片", icon: "✨", dropRate: 0.1, gainOnCorrect: 1, rare: true }
    ],
    items: [
      { id: "apple", name: "苹果", icon: "🍎", cost: { coin: 5 }, effect: { str: 1 }, consumable: true, unlockLevel: 1 },
      { id: "lamp", name: "小台灯", icon: "💡", cost: { coin: 4, shard: 2 }, effect: { str: 25 }, consumable: false, unlockLevel: 2 }
    ]
  });
  const base = Game.createDefaultSave(config);
  base.level = 2;
  base.wallet.coin = 3;
  const poor = Game.purchaseItem(config, base, "apple");
  assert.equal(poor.ok, false);
  assert.equal(poor.code, "insufficient");
  assert.equal(poor.save.wallet.coin, 3);
  assert.equal(poor.save.inventory.apple, undefined);
  assert.equal(base.wallet.coin, 3);

  const lockedSave = plain(base);
  lockedSave.level = 1;
  lockedSave.wallet.coin = 100;
  assert.equal(Game.purchaseItem(config, lockedSave, "lamp").code, "locked");

  const multiSave = plain(base);
  multiSave.wallet.coin = 4;
  multiSave.wallet.shard = 1;
  const shortShard = Game.purchaseItem(config, multiSave, "lamp");
  assert.equal(shortShard.ok, false);
  assert.deepEqual(plain(shortShard.shortfalls), [{ currencyId: "shard", amount: 1 }]);
  assert.equal(shortShard.save.wallet.coin, 4);

  multiSave.wallet.shard = 3;
  const bought = Game.purchaseItem(config, multiSave, "lamp");
  assert.equal(bought.ok, true);
  assert.equal(bought.save.wallet.coin, 0);
  assert.equal(bought.save.wallet.shard, 1);
  assert.equal(bought.save.furniture.lamp, true);
  assert.equal(bought.save.attributes.str, 25);

  const again = Game.purchaseItem(config, bought.save, "lamp");
  assert.equal(again.ok, false);
  assert.equal(again.code, "owned");
  assert.deepEqual(plain(again.save), plain(bought.save));
});

test("家具效果按配置原值直接加成，不受成长职能影响", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({});
  const save = Game.createDefaultSave(config);
  save.level = 3;
  save.wallet.coin = 100;
  save.attributes.mood = 100; // 成长加成 = +100%
  const result = Game.purchaseItem(config, save, "lamp");
  assert.equal(result.ok, true);
  assert.equal(result.save.attributes.str, 25);
  assert.equal(result.save.attributes.mood, 100);
});

test("等级使用阈值表及 1.6 倍超表扩展，可跳级且存档等级不下降", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({});
  assert.equal(config.levelThresholds[9], 1000);
  assert.equal(Game.calculateLevel(config, { str: 999 }), 9);
  assert.equal(Game.calculateLevel(config, { str: 1000 }), 10);
  assert.equal(Game.calculateLevel(config, { str: 1599 }), 10);
  assert.equal(Game.calculateLevel(config, { str: 1600 }), 11);
  assert.equal(Game.calculateLevel(config, { str: 2559 }), 11);
  assert.equal(Game.calculateLevel(config, { str: 2560 }), 12);

  const save = Game.createDefaultSave(config);
  save.attributes.str = 150;
  const jumped = Game.recomputeLevel(config, save);
  assert.equal(save.level, 1);
  assert.equal(jumped.level, 6);

  const highLevel = Game.createDefaultSave(config);
  highLevel.level = 12;
  assert.equal(Game.recomputeLevel(config, highLevel).level, 12);

  const progress = Game.levelProgress(config, { level: 3, attributes: { str: 30, int: 0, mood: 0 } });
  assert.equal(progress.currentThreshold, 25);
  assert.equal(progress.nextThreshold, 50);
  assert.equal(progress.pointsToNext, 20);
  assert.equal(Math.round(progress.percent), 20);
});

test("答错只增加答题与错误统计，不改变钱包、属性和等级", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({});
  const save = Game.createDefaultSave(config);
  const before = plain(save);
  const result = Game.applyAnswer(config, save, answerEvent({ correct: false }), {
    now: atLocal(2026, 4, 1),
    rng: () => 0
  });
  assert.deepEqual(plain(result.save.wallet), before.wallet);
  assert.deepEqual(plain(result.save.attributes), before.attributes);
  assert.equal(result.save.level, before.level);
  assert.equal(result.save.stats.totalPlayed, 1);
  assert.equal(result.save.stats.totalCorrect, 0);
  assert.equal(result.save.knowledge["material-1::point-1"].wrong, 1);
  assert.equal(result.save.knowledge["material-1::point-1"].correct, 0);
  assert.equal(result.save.knowledge["material-1::point-1"].lastAt, null);
});

test("配置深合并补齐缺省、回退非法值并忽略未知字段", () => {
  const Game = loadGame();
  const defaults = Game.migrateConfig({});
  assert.equal(Game.validateConfig({}).ok, true);
  assert.equal(Game.validateConfig(defaults).ok, true);
  assert.equal(defaults.levelBonusPerLevel, 0.1);
  assert.equal(defaults.currencies.length, 2);
  assert.equal(defaults.sfx.categories.correct, true);

  const merged = Game.migrateConfig({
    levelBonusPerLevel: 0.25,
    repeatRewardMult: -3,
    unknownTopLevel: "ignored",
    currencies: [
      { id: "coin", name: "金币", icon: "🪙", dropRate: 3, gainOnCorrect: -2, rare: false, unknown: true },
      { id: "coin", name: "重复项" }
    ],
    sfx: { volume: 5, categories: { buy: false }, custom: { buy: "media-1", bad: "" } }
  });
  assert.equal(merged.levelBonusPerLevel, 0.25);
  assert.equal(merged.repeatRewardMult, 0.2);
  assert.equal(merged.unknownTopLevel, undefined);
  assert.equal(merged.currencies.length, 1);
  assert.equal(merged.currencies[0].name, "金币");
  assert.equal(merged.currencies[0].dropRate, 1);
  assert.equal(merged.currencies[0].gainOnCorrect, 5);
  assert.equal(merged.currencies[0].unknown, undefined);
  assert.equal(merged.sfx.volume, 1);
  assert.equal(merged.sfx.categories.correct, true);
  assert.equal(merged.sfx.categories.buy, false);
  assert.deepEqual(plain(merged.sfx.custom), { buy: "media-1" });
  assert.equal(merged.roles.length, 3);
  assert.equal(merged.levelThresholds[0], 0);

  const invalid = Game.validateConfig({
    currencies: [{ id: "rare_only", name: "稀有", icon: "✨", dropRate: 1.2, gainOnCorrect: 1, rare: true }],
    levelThresholds: [5, 5],
    items: [{
      id: "bad_item",
      name: "错误商品",
      icon: "❔",
      cost: { coin: -1 },
      effect: { missing_attr: 2 },
      consumable: true,
      unlockLevel: 0
    }]
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((message) => /非稀有货币/.test(message)));
  assert.ok(invalid.errors.some((message) => /0–100%/.test(message)));
  assert.ok(invalid.errors.some((message) => /从 0 开始/.test(message)));
  assert.ok(invalid.errors.some((message) => /不存在的属性/.test(message)));
});

test("存档迁移补齐缺字段、保留隐藏键，受损坏 JSON 备份后不抛错", () => {
  const Game = loadGame();
  const config = Game.migrateConfig({});
  const migrated = Game.migrateSave({
    wallet: { coin: 9, legacy_currency: 4 },
    attributes: { str: 12, legacy_attr: 7 },
    inventory: { apple: 2, removed_item: 3 },
    furniture: { lamp: true, removed_furniture: true },
    knowledge: { "m-1::p-1": { read: true, correct: 2, wrong: 1 } }
  }, config);
  assert.equal(migrated.wallet.coin, 9);
  assert.equal(migrated.wallet.shard, 0);
  assert.equal(migrated.wallet.legacy_currency, 4);
  assert.equal(migrated.attributes.str, 12);
  assert.equal(migrated.attributes.legacy_attr, 7);
  assert.equal(migrated.attributes.int, 0);
  assert.equal(migrated.inventory.removed_item, 3);
  assert.equal(migrated.furniture.removed_furniture, true);
  assert.equal(migrated.knowledge["m-1::p-1"].read, true);
  assert.equal(migrated.stats.playDays, 0);
  assert.equal(migrated.stats.lastPlayDay, "");
  assert.equal(migrated.level, 2);

  const data = new Map([
    [Game.STORAGE_KEYS.config, JSON.stringify(config)],
    [Game.STORAGE_KEYS.save, "{broken json"]
  ]);
  const storage = {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    }
  };
  assert.doesNotThrow(() => {
    const result = Game.init({ storage, now: () => 123456 });
    assert.equal(result.ready, true);
  });
  assert.equal(data.get(`${Game.STORAGE_KEYS.save}_corrupt_123456`), "{broken json");
  assert.equal(JSON.parse(data.get(Game.STORAGE_KEYS.save)).wallet.coin, 0);
  assert.equal(Game._parseStoredJson("{broken").ok, false);
});

test("最终关与普通知识点使用不同 knowledge key", () => {
  const Game = loadGame();
  assert.equal(
    Game.knowledgeKeyForEvent(answerEvent()),
    "material-1::point-1"
  );
  assert.equal(
    Game.knowledgeKeyForEvent(answerEvent({
      mode: "final",
      source: "final",
      pointId: null,
      questionId: null,
      finalIndex: 3
    })),
    "material-1::final::3"
  );
  assert.equal(
    Game.knowledgeKeyForEvent(answerEvent({
      mode: "final",
      source: "final",
      pointId: null,
      questionId: "final-q7",
      finalIndex: 3
    })),
    "material-1::final::final-q7"
  );
});

test("localStorage 不可用时退化为内存存档且奖励仍可结算", () => {
  const Game = loadGame();
  const brokenStorage = {
    getItem() {
      throw new Error("storage blocked");
    },
    setItem() {
      throw new Error("storage blocked");
    }
  };
  const initialized = Game.init({ storage: brokenStorage });
  assert.equal(initialized.ready, true);
  assert.equal(initialized.persistent, false);
  const result = Game.recordAnswer(answerEvent());
  assert.equal(result.reward.amountByCurrency.coin, 5);
  assert.equal(Game.isPersistent(), false);
  assert.equal(Game.getSave().wallet.coin, 5);
});

test("Engine 同一道题实例重复调用结果回调只结算一次", () => {
  const events = [];
  const context = {
    console,
    document: {
      addEventListener() {},
      removeEventListener() {},
      querySelector() {
        return null;
      }
    },
    window: {
      BioApp: {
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
          questionKey(question) {
            return question.id || "";
          }
        }
      }
    }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "engine.js"), "utf8");
  vm.runInNewContext(source, context, { filename: "engine.js" });
  const Engine = context.window.BioApp.Engine;
  const engine = new Engine({
    onAnswerResult(event) {
      events.push(event);
    }
  });
  engine.state = {
    material: { id: "m-1" },
    currentTask: { point: { id: "p-1" } },
    currentQuestion: { id: "q-1" },
    currentContext: { material: { id: "m-1" }, point: { id: "p-1" }, v1Point: true },
    mode: "learn",
    wrongBookMode: false,
    currentQuestionInstance: 4,
    currentQuestionSettled: false
  };
  engine.emitAnswerResult({ status: "correct" }, engine.state.currentContext);
  engine.emitAnswerResult({ status: "correct" }, engine.state.currentContext);
  assert.equal(events.length, 1);
  assert.deepEqual(plain(events[0]), {
    materialId: "m-1",
    pointId: "p-1",
    questionId: "q-1",
    finalIndex: null,
    mode: "learn",
    source: "v1",
    correct: true
  });

  engine.state.currentQuestionInstance = 5;
  engine.state.currentQuestionSettled = false;
  engine.emitAnswerResult({ status: "wrong" }, engine.state.currentContext);
  assert.equal(events.length, 2);
  assert.equal(events[1].correct, false);
});

test("Engine 结果事件覆盖 v2、复习、补救、错题专项与最终关，阅读回调按知识点去重", () => {
  const answers = [];
  const reads = [];
  const context = {
    console,
    document: {
      addEventListener() {},
      removeEventListener() {},
      querySelector() {
        return null;
      }
    },
    window: {
      BioApp: {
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
          questionKey(question) {
            return question.id || "";
          }
        }
      }
    }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "engine.js"), "utf8");
  vm.runInNewContext(source, context, { filename: "engine.js" });
  const Engine = context.window.BioApp.Engine;
  const engine = new Engine({
    onAnswerResult(event) {
      answers.push(event);
    },
    onPointRead(event) {
      reads.push(event);
    }
  });
  const baseState = {
    material: { id: "m-1" },
    currentTask: { point: { id: "p-1" }, material: { id: "m-1" } },
    currentQuestion: { id: "q-1" },
    mode: "learn",
    crossMaterialReview: false,
    wrongBookMode: false,
    readPointIds: new Set()
  };
  const settle = (state, answerContext, question, task) => {
    engine.state = {
      ...baseState,
      ...state,
      currentContext: answerContext,
      currentQuestion: question || { id: "q-1" },
      currentTask: task || baseState.currentTask,
      currentQuestionSettled: false
    };
    engine.emitAnswerResult({ status: "correct" }, engine.state.currentContext);
  };

  settle({}, { material: { id: "m-1" }, point: { id: "p-1" }, v2Check: true });
  assert.equal(answers[0].source, "v2");
  assert.equal(answers[0].mode, "learn");

  settle({ mode: "review" }, { material: { id: "m-1" }, point: { id: "p-1" }, reviewPoint: true });
  assert.equal(answers[1].source, "review");
  assert.equal(answers[1].mode, "review");

  settle({ mode: "review", wrongBookMode: true }, {
    material: { id: "m-1" },
    point: { id: "p-1" },
    reviewPoint: true
  });
  assert.equal(answers[2].source, "review");
  assert.equal(answers[2].mode, "wrong");

  settle({}, { material: { id: "m-1" }, point: { id: "p-1" }, remedy: true });
  assert.equal(answers[3].source, "remedy");

  settle(
    { mode: "review" },
    { material: { id: "m-1" }, point: { id: "融合挑战" }, final: true },
    { id: "final-q" },
    { kind: "final", questionIndex: 2, material: { id: "m-1" } }
  );
  assert.deepEqual(plain(answers[4]), {
    materialId: "m-1",
    pointId: null,
    questionId: "final-q",
    finalIndex: 2,
    mode: "final",
    source: "final",
    correct: true
  });

  engine.state = { ...baseState, readPointIds: new Set() };
  engine.markPointRead({ id: "p-1" }, "v1", { id: "m-1" });
  engine.markPointRead({ id: "p-1" }, "v1", { id: "m-1" });
  assert.equal(reads.length, 1);
  assert.deepEqual(plain(reads[0]), {
    materialId: "m-1",
    pointId: "p-1",
    mode: "learn",
    source: "v1"
  });
});
