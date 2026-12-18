const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadBioApp() {
  const store = {
    getAll() {
      const request = {};
      queueMicrotask(() => {
        request.result = [];
        request.onsuccess();
      });
      return request;
    }
  };
  const database = {
    transaction() {
      return {
        objectStore() {
          return store;
        }
      };
    }
  };
  const fakeIndexedDB = {
    open() {
      const request = { result: database };
      queueMicrotask(() => request.onsuccess());
      return request;
    }
  };
  const context = {
    Blob,
    FileReader: function FileReader() {},
    URL,
    atob,
    btoa,
    console,
    indexedDB: fakeIndexedDB,
    window: { indexedDB: fakeIndexedDB }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "db.js"), "utf8");
  vm.runInNewContext(source, context, { filename: "db.js" });
  return context.window.BioApp;
}

function sampleData() {
  return JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "bio-quest-v2-sample.json"), "utf8")
  );
}

test("v2 测试资料通过契约校验并收集教学步图片", () => {
  const BioApp = loadBioApp();
  const data = BioApp.Data.validateData(sampleData());

  assert.equal(data.format, "bio-quest-v2");
  assert.deepEqual(
    plain(BioApp.Images.references({ data })).map((image) => image.file),
    ["cell__01.png"]
  );
});

test("v2 无效 question_id 会指出资料、知识点和具体字段", () => {
  const BioApp = loadBioApp();
  const data = sampleData();
  data.levels[0].points[0].lesson_steps[2].question_id = "L1-P1-MISSING";

  assert.throws(
    () => BioApp.Data.validateData(data),
    (error) => {
      assert.match(error.message, /主动运输与浓度梯度/);
      assert.match(error.message, /L1-P1/);
      assert.match(error.message, /lesson_steps\[2\]\.question_id/);
      return true;
    }
  );
});

test("v2 收齐分段后才检查跨段图片总表一致性", () => {
  const BioApp = loadBioApp();
  const complete = sampleData();
  const first = {
    ...complete,
    part: 1,
    total_parts: 2,
    final: [],
    summary_md: "",
    images: []
  };
  const second = {
    ...complete,
    part: 2,
    total_parts: 2,
    levels: [{
      ...complete.levels[0],
      id: "L2",
      title: "第二关",
      points: [{
        ...complete.levels[0].points[0],
        id: "L2-P1",
        name: "第二知识点",
        questions: complete.levels[0].points[0].questions.map((question) => ({
          ...question,
          id: question.id.replace("L1-P1", "L2-P1")
        })),
        lesson_steps: complete.levels[0].points[0].lesson_steps.map((step) =>
          step.kind === "check"
            ? { ...step, question_id: step.question_id.replace("L1-P1", "L2-P1") }
            : { ...step, image: "" }
        )
      }]
    }],
    images: [],
    summary_md: "## 汇总"
  };
  second.images = [{ file: "cell__01.png", desc: "第一段共享图片" }];

  assert.doesNotThrow(() => BioApp.Data.validateData(first));
  const merged = BioApp.Data.mergeMaterial(null, BioApp.Data.validateData(first));
  assert.doesNotThrow(() => BioApp.Data.mergeMaterial(merged, BioApp.Data.validateData(second)));
});

test("v2 收集完整后缺少图片总表会定位到教学步字段", () => {
  const BioApp = loadBioApp();
  const data = sampleData();
  data.images = [];

  assert.throws(
    () => BioApp.Data.validateCollectedV2(data, [1]),
    (error) => {
      assert.match(error.message, /资料「/);
      assert.match(error.message, /L1-P1/);
      assert.match(error.message, /lesson_steps\[0\]\.image/);
      return true;
    }
  );
});

test("v2 末段先导入、前段后导入也能正常合并", () => {
  const BioApp = loadBioApp();
  const complete = sampleData();
  const first = {
    ...complete,
    part: 1,
    total_parts: 3,
    final: [],
    summary_md: "",
    images: []
  };
  const second = {
    ...complete,
    part: 3,
    total_parts: 3,
    levels: [{
      ...complete.levels[0],
      id: "L2",
      title: "第二关",
      points: [{
        ...complete.levels[0].points[0],
        id: "L2-P1",
        name: "第二知识点",
        questions: complete.levels[0].points[0].questions.map((question) => ({
          ...question,
          id: question.id.replace("L1-P1", "L2-P1")
        })),
        lesson_steps: complete.levels[0].points[0].lesson_steps.map((step) =>
          step.kind === "check"
            ? { ...step, question_id: step.question_id.replace("L1-P1", "L2-P1") }
            : { ...step, image: "" }
        )
      }]
    }],
    images: [{ file: "cell__01.png", desc: "共享图片" }]
  };

  const lastFirst = BioApp.Data.mergeMaterial(null, BioApp.Data.validateData(second));
  assert.doesNotThrow(() =>
    BioApp.Data.mergeMaterial(lastFirst, BioApp.Data.validateData(first))
  );
});

test("v2 分段 total_parts 不一致时拒绝覆盖已有资料", () => {
  const BioApp = loadBioApp();
  const existingData = BioApp.Data.validateData(sampleData());
  const existing = BioApp.Data.mergeMaterial(null, existingData);
  const incoming = {
    ...sampleData(),
    part: 2,
    total_parts: 3,
    final: [],
    summary_md: "",
    images: []
  };

  assert.throws(
    () => BioApp.Data.mergeMaterial(existing, BioApp.Data.validateData(incoming)),
    (error) => {
      assert.match(error.message, /total_parts/);
      return true;
    }
  );
});

test("v2 每道 learn 必须且只能在路线中出现一次", () => {
  const BioApp = loadBioApp();
  const data = sampleData();
  data.levels[0].points[0].lesson_steps.splice(2, 1);

  assert.throws(
    () => BioApp.Data.validateData(data),
    (error) => {
      assert.match(error.message, /L1-P1-Q1/);
      assert.match(error.message, /lesson_steps/);
      return true;
    }
  );
});

test("现有 v1 资料仍通过原导入校验", () => {
  const BioApp = loadBioApp();
  const v1 = {
    format: "bio-quest-v1",
    id: "legacy",
    title: "旧资料",
    part: 1,
    total_parts: 1,
    levels: [{
      id: "L1",
      title: "第一关",
      type: "概念",
      goal: "验证兼容",
      points: [{
        id: "L1-P1",
        name: "旧知识点",
        card: { front: "旧正面", back: "旧背面", image: "" },
        hint: "",
        alt_explanation: "",
        questions: [{
          kind: "judge",
          role: "learn",
          stem: "旧题仍可判定。",
          image: "",
          answer: true,
          explain: "旧题型兼容。"
        }]
      }]
    }],
    final: [],
    summary_md: "",
    images: []
  };

  assert.equal(BioApp.Data.validateData(v1).format, "bio-quest-v1");
});
