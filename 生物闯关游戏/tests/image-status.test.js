const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadBioApp(storedFiles) {
  const store = {
    getAll() {
      const request = {};
      queueMicrotask(() => {
        request.result = storedFiles.map((file) => ({ file }));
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

function makeMaterial() {
  return {
    data: {
      levels: [
        {
          points: [
            {
              card: { image: "card.png" },
              questions: [{ image: "question.png" }]
            }
          ]
        }
      ],
      final: [{ image: "final.png" }],
      images: []
    }
  };
}

test("缺图状态包含内容中引用但未写入顶层清单的图片", async () => {
  const BioApp = loadBioApp(["question.png"]);
  const status = await BioApp.Images.status(makeMaterial());

  assert.deepEqual(
    plain(status.declared).map((image) => image.file).sort(),
    ["card.png", "final.png", "question.png"]
  );
  assert.deepEqual(
    plain(status.missing).map((image) => image.file).sort(),
    ["card.png", "final.png"]
  );
  assert.deepEqual(
    plain(status.available).map((image) => image.file),
    ["question.png"]
  );
});

test("顶层清单中的图片也纳入缺图状态", async () => {
  const material = makeMaterial();
  material.data.images = [{ file: "manifest-only.png", desc: "清单图片" }];
  const BioApp = loadBioApp(["card.png", "final.png", "question.png"]);
  const status = await BioApp.Images.status(material);

  assert.deepEqual(plain(status.missing), [
    { file: "manifest-only.png", desc: "清单图片" }
  ]);
});
