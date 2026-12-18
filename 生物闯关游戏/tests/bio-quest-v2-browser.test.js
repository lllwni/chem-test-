const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const browserCandidates = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
];

function findBrowser() {
  return browserCandidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCdpToStop(port) {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(250)
      });
    } catch (_) {
      return;
    }
    await delay(100);
  }
}

async function removeTempDirectory(tempDir) {
  let lastError = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (!fs.existsSync(tempDir)) return;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(
    `浏览器临时目录未清理：${tempDir}${lastError ? `（${lastError.message}）` : ""}`
  );
}

async function waitForJson(url) {
  let lastError = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw lastError || new Error(`等待 ${url} 超时`);
}

async function waitForPage(port, harnessUrl) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const pages = await waitForJson(`http://127.0.0.1:${port}/json/list`);
    const page = pages.find((entry) => entry.type === "page" && entry.url === harnessUrl);
    if (page) return page;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("浏览器没有打开测试页面");
}

async function openCdp(browserPath, harnessUrl, profileDir, port, readyExpression) {
  const browserProcess = spawn(browserPath, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--allow-file-access-from-files",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    harnessUrl
  ], {
    windowsHide: true,
    stdio: "ignore"
  });
  const page = await waitForPage(port, harnessUrl);
  assert.ok(page && page.webSocketDebuggerUrl, "浏览器没有返回可调试页面");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const handler = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(message.error.message));
    else handler.resolve(message.result);
  });

  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params: params || {} }));
  });

  async function evaluate(expression) {
    const response = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    }
    return response.result ? response.result.value : undefined;
  }

  const readyProbe = readyExpression || "Boolean(window.__engineTestReady)";
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await evaluate(readyProbe)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(await evaluate(readyProbe), true, "测试页面未就绪");
  return {
    evaluate,
    send,
    async close() {
      try {
        // Closing the page socket only detaches our client. Browser.close tears down
        // the complete Chromium process tree that owns the temporary profile.
        send("Browser.close").catch(() => {});
      } catch (_) { /* browser may already be gone */ }
      await waitForCdpToStop(port);
      try { socket.close(); } catch (_) { /* no-op */ }
      if (browserProcess.exitCode == null) {
        try { browserProcess.kill(); } catch (_) { /* no-op */ }
      }
    }
  };
}

async function runBrowserTest(callback) {
  const browser = findBrowser();
  if (!browser) return null;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bioquest-v2-browser-"));
  const profileDir = path.join(tempDir, "profile");
  const harnessPath = path.join(tempDir, "harness.html");
  const sample = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "bio-quest-v2-sample.json"), "utf8")
  );
  const source = (name) => pathToFileURL(path.join(__dirname, "..", name)).href;
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>v2 engine test</title>
  <link rel="stylesheet" href="${source("style.css")}">
  <link rel="stylesheet" href="${source("libs/katex.min.css")}">
</head>
<body>
  <div id="mount"></div>
  <div id="status"></div>
  <div id="progress"></div>
  <script src="${source("libs/marked.min.js")}"></script>
  <script src="${source("libs/katex.min.js")}"></script>
  <script src="${source("libs/mhchem.min.js")}"></script>
  <script src="${source("db.js")}"></script>
  <script src="${source("renderer.js")}"></script>
  <script>
    window.__spoken = [];
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: class MockSpeechSynthesisUtterance {
        constructor(text) {
          this.text = text;
        }
      }
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices() {
          return [
            { name: "其他中文声音", lang: "zh-CN", default: true },
            {
              name: "Microsoft Yunxia Online (Natural) - Chinese (Mainland)",
              lang: "zh-CN",
              default: false
            }
          ];
        },
        cancel() {},
        speak(utterance) {
          window.__spoken.push({
            text: utterance.text,
            lang: utterance.lang,
            voice: utterance.voice && utterance.voice.name
          });
        }
      }
    });
  </script>
  <script src="${source("speech.js")}"></script>
  <script>
    window.__rates = [];
    BioApp.SRS = {
      questionKey(question) { return question && question.id || ""; },
      ratingFor(attempt) { return attempt && (attempt.hadWrong || attempt.usedHint || attempt.usedAlt) ? "Hard" : "Good"; },
      async rate(options) {
        window.__rates.push(options);
        return options;
      }
    };
  </script>
  <script src="${source("engine.js")}"></script>
  <script>
    window.__sample = ${JSON.stringify(sample)};
    window.__makeMaterial = function () {
      return {
        id: window.__sample.id,
        title: window.__sample.title,
        data: JSON.parse(JSON.stringify(window.__sample)),
        progress: { passed: [], pending: [], v2: null }
      };
    };
    window.__start = function (material, pointId) {
      if (window.__engine) window.__engine.stop(false);
      window.__saved = null;
      window.__engine = new BioApp.Engine({
        mount: document.getElementById("mount"),
        statusBar: document.getElementById("status"),
        progressLabel: document.getElementById("progress"),
        onProgress(value) { window.__saved = JSON.parse(JSON.stringify(value)); }
      });
      window.__engine.start({
        material,
        mode: "learn",
        startPointId: pointId || null
      });
      return true;
    };
    window.__text = function (selector) {
      const node = document.querySelector(selector);
      return node ? node.textContent.replace(/\\s+/g, " ").trim() : "";
    };
    window.__clickButton = function (label, scope) {
      const root = scope ? document.querySelector(scope) : document;
      const button = Array.from(root.querySelectorAll("button")).find((item) => item.textContent.includes(label));
      if (!button) throw new Error("找不到按钮：" + label);
      button.click();
      return true;
    };
    window.__engineTestReady = true;
  </script>
</body>
</html>`;
  fs.writeFileSync(harnessPath, html);
  const port = await freePort();
  let cdp = null;
  try {
    cdp = await openCdp(browser, pathToFileURL(harnessPath).href, profileDir, port);
    return await callback(cdp);
  } finally {
    if (cdp) await cdp.close();
    await removeTempDirectory(tempDir);
    assert.equal(fs.existsSync(tempDir), false, `浏览器临时目录未清理：${tempDir}`);
  }
}

async function runIndexBrowserTest(callback) {
  const browser = findBrowser();
  if (!browser) return null;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bioquest-index-browser-"));
  const profileDir = path.join(tempDir, "profile");
  const harnessPath = path.join(tempDir, "index.html");
  const workspaceUrl = pathToFileURL(path.join(__dirname, "..") + path.sep).href;
  const speechMock = `<script>
    window.__spoken = [];
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: class MockSpeechSynthesisUtterance {
        constructor(text) {
          this.text = text;
        }
      }
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices() {
          return [
            { name: "其他中文声音", lang: "zh-CN", default: true },
            {
              name: "Microsoft Yunxia Online (Natural) - Chinese (Mainland)",
              lang: "zh-CN",
              default: false
            }
          ];
        },
        cancel() {},
        speak(utterance) {
          window.__spoken.push({
            text: utterance.text,
            lang: utterance.lang,
            voice: utterance.voice && utterance.voice.name
          });
        }
      }
    });
  </script>`;
  let html = fs.readFileSync(path.join(__dirname, "..", "生物闯关游戏.html"), "utf8");
  html = html
    .replace("<head>", `<head><base href="${workspaceUrl}">${speechMock}`)
    .replace(/<link rel="stylesheet" href="https:\/\/cdn\.jsdelivr\.net\/[^"]+">\s*/g, "")
    .replace(/<script defer src="https:\/\/cdn\.jsdelivr\.net\/[^"]+"><\/script>\s*/g, "");
  fs.writeFileSync(harnessPath, html);
  const port = await freePort();
  let cdp = null;
  try {
    cdp = await openCdp(
      browser,
      pathToFileURL(harnessPath).href,
      profileDir,
      port,
      "Boolean(window.BioApp && BioApp.App && BioApp.App.state && BioApp.App.state.engine)"
    );
    return await callback(cdp);
  } finally {
    if (cdp) await cdp.close();
    await removeTempDirectory(tempDir);
    assert.equal(fs.existsSync(tempDir), false, `浏览器临时目录未清理：${tempDir}`);
  }
}

test("学习步骤可按设置自动朗读，并在切换步骤时更新内容", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate("BioApp.Speech.setAutoRead(true)");
    await evaluate("__start(__makeMaterial())");
    const firstSpeech = await evaluate("window.__spoken[0]");
    assert.doesNotMatch(firstSpeech.text, /主动运输与浓度梯度/);
    assert.match(firstSpeech.text, /标记①/);
    assert.equal(firstSpeech.lang, "zh-CN");
    assert.equal(
      firstSpeech.voice,
      "Microsoft Yunxia Online (Natural) - Chinese (Mainland)"
    );

    await evaluate("__clickButton('继续')");
    const nextSpeech = await evaluate("window.__spoken[window.__spoken.length - 1]");
    assert.match(nextSpeech.text, /载体蛋白参与/);
    assert.doesNotMatch(nextSpeech.text, /ATP 水解/);
  });
});

test("关闭自动朗读后仍可手动朗读翻卡正面和背面", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate(`(() => {
      BioApp.Speech.setAutoRead(false);
      __start(__makeMaterial());
      __engine.showCard({
        point: {
          id: "speech-card",
          name: "朗读测试卡片",
          card: { front: "细胞膜控制物质进出", back: "选择透过性是关键" }
        },
        level: { title: "测试关", type: "概念" },
        material: __engine.state.material
      });
    })()`);
    assert.equal(await evaluate("window.__spoken.length"), 0);

    await evaluate("document.querySelector('#cardSpeakBtn').click()");
    assert.match(await evaluate("window.__spoken[0].text"), /细胞膜控制物质进出/);

    await evaluate("document.querySelector('#cardFlipBtn').click()");
    await evaluate("document.querySelector('#cardSpeakBtn').click()");
    assert.match(
      await evaluate("window.__spoken[window.__spoken.length - 1].text"),
      /选择透过性是关键/
    );
  });
});

test("设置中的自动朗读开关会保存并立即生效", { skip: !findBrowser() }, async () => {
  await runIndexBrowserTest(async ({ evaluate }) => {
    await evaluate("document.querySelector('#settingsBtn').click()");
    assert.equal(
      await evaluate("Boolean(document.querySelector('#speechAutoReadToggle'))"),
      true
    );
    await evaluate("document.querySelector('#speechAutoReadToggle').click()");
    const state = await evaluate(`(async () => ({
      checked: document.querySelector("#speechAutoReadToggle").checked,
      enabled: BioApp.Speech.isAutoRead(),
      saved: await BioApp.DB.getSetting("speechAutoRead", false)
    }))()`);
    assert.deepEqual(state, { checked: true, enabled: true, saved: true });
  });
});

test("v2 学习页只显示一步、继续手动、答对不自动翻页", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate("__start(__makeMaterial())");
    assert.match(await evaluate("__text('#v2StepContent')"), /标记①/);
    assert.doesNotMatch(await evaluate("__text('#v2StepContent')"), /载体蛋白参与/);
    assert.match(await evaluate("__text('.v2-step-counter')"), /第 1 \/ 4 步/);

    await evaluate("__clickButton('继续')");
    assert.match(await evaluate("__text('#v2StepContent')"), /载体蛋白参与/);
    assert.doesNotMatch(await evaluate("__text('#v2StepContent')"), /ATP 水解/);

    await evaluate("__clickButton('继续')");
    assert.match(await evaluate("__text('#questionStem')"), /根细胞逆浓度梯度吸收钾离子/);
    assert.equal(await evaluate("__text('.lesson-recap summary')"), "回看刚才的讲解");
    await evaluate("document.querySelector('.lesson-recap').open = true");
    assert.match(await evaluate("__text('.lesson-recap-body')"), /载体蛋白参与/);
    await evaluate("document.querySelector('[data-original-option=\"1\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    assert.equal(await evaluate("window.__engine.state.v2Run.stepIndex"), 2);
    assert.match(await evaluate("__text('.feedback-panel')"), /载体并消耗/);

    await evaluate("__clickButton('继续', '.feedback-panel')");
    assert.equal(await evaluate("window.__engine.state.v2Run.stepIndex"), 3);
    assert.match(await evaluate("__text('#v2StepContent')"), /ATP 水解/);
    const formulaHtml = await evaluate(
      `BioApp.Renderer.md(${JSON.stringify("ATP 水解：$\\ce{ATP -> ADP + Pi}$")})`
    );
    assert.match(formulaHtml, /data-math-expression/);
    const stepHtml = await evaluate("document.querySelector('#v2StepContent').innerHTML");
    assert.match(stepHtml, /data-math-expression/, stepHtml);
    assert.equal(await evaluate("window.__rates.length"), 0);

    await evaluate("document.querySelector('#v2PreviousBtn').click()");
    assert.ok(await evaluate("Boolean(document.querySelector('.v2-completed-check'))"));
    assert.equal(await evaluate("window.__engine.state.stats.correct"), 1);
    await evaluate("document.querySelector('#v2NextBtn').click()");
    assert.match(await evaluate("__text('#v2StepContent')"), /ATP 水解/);
    assert.equal(await evaluate("window.__engine.state.stats.correct"), 1);
  });
});

test("答题反馈中的截断预览仍保留化学式分隔符", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    const previewHtml = await evaluate(
      `BioApp.Renderer.md(BioApp.Renderer.truncate(${JSON.stringify("氮气约占空气体积的五分之四，化学式写作 $\\ce{N2}$，两个氮原子通过三键结合。")}, 40))`
    );
    assert.match(previewHtml, /data-math-expression="\\ce\{N2\}"/);
    assert.match(previewHtml, /class="katex"/);
    assert.doesNotMatch(previewHtml, /math-error/);

    await evaluate(`(() => {
      const material = __makeMaterial();
      material.data.levels[0].points[0].questions[0].explain =
        "氮气约占空气体积的五分之四，化学式写作 $\\\\ce{N2}$，两个氮原子通过三键结合。";
      __start(material);
      return true;
    })()`);
    await evaluate("__clickButton('继续')");
    await evaluate("__clickButton('继续')");
    await evaluate("document.querySelector('[data-original-option=\"1\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");

    const feedbackHtml = await evaluate("document.querySelector('#feedbackSlot').innerHTML");
    assert.match(feedbackHtml, /data-math-expression="\\ce\{N2\}"/, feedbackHtml);
    assert.match(feedbackHtml, /class="katex"/, feedbackHtml);
    assert.doesNotMatch(feedbackHtml, /math-error/, feedbackHtml);
  });
});

test("v2 答错可补救并回到原题，完成时只写一次复习排期", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate("__start(__makeMaterial())");
    await evaluate("__clickButton('继续')");
    await evaluate("__clickButton('继续')");
    await evaluate("document.querySelector('[data-original-option=\"0\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    assert.match(await evaluate("__text('.feedback-panel')"), /离子不容易/);
    assert.match(await evaluate("__text('.feedback-panel')"), /逆浓度梯度/);

    await evaluate("__clickButton('做本点补救题', '.feedback-panel')");
    assert.match(await evaluate("__text('#questionStem')"), /主动运输可以逆浓度/);
    await evaluate("document.querySelector('[data-value=\"true\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    await evaluate("__clickButton('回到原题', '.feedback-panel')");
    assert.match(await evaluate("__text('#questionStem')"), /根细胞逆浓度梯度吸收钾离子/);

    await evaluate("document.querySelector('[data-original-option=\"1\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    await evaluate("__clickButton('继续', '.feedback-panel')");
    await evaluate("__clickButton('完成知识点', '.v2-lesson-nav')");
    assert.equal(await evaluate("window.__rates.length"), 1);

    await evaluate("__start(window.__saved, 'L1-P1')");
    await evaluate("__clickButton('完成知识点', '.v2-lesson-nav')");
    assert.equal(await evaluate("window.__rates.length"), 1);
  });
});

test("v2 刷新式恢复回到保存的知识点步骤", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate("__start(__makeMaterial())");
    await evaluate("__clickButton('继续')");
    assert.equal(await evaluate("window.__saved.progress.v2.points['L1-P1'].stepIndex"), 1);

    await evaluate("__start(window.__saved, 'L1-P1')");
    assert.equal(await evaluate("window.__engine.state.v2Run.stepIndex"), 1);
    assert.match(await evaluate("__text('#v2StepContent')"), /载体蛋白参与/);

    const persistedStep = await evaluate(`(async () => {
      const material = __makeMaterial();
      const mount = document.getElementById("mount");
      const firstEngine = new BioApp.Engine({
        mount,
        statusBar: document.getElementById("status"),
        progressLabel: document.getElementById("progress"),
        onProgress(value) {
          BioApp.DB.saveMaterial(value);
        }
      });
      firstEngine.start({ material, mode: "learn", startPointId: "L1-P1" });
      __clickButton("继续");
      let stored = null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        stored = await BioApp.DB.get("materials", material.id);
        if (stored && stored.progress && stored.progress.v2
          && stored.progress.v2.points["L1-P1"].stepIndex === 1) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      firstEngine.stop(false);
      const resumedEngine = new BioApp.Engine({
        mount,
        statusBar: document.getElementById("status"),
        progressLabel: document.getElementById("progress")
      });
      resumedEngine.start({ material: stored, mode: "learn", startPointId: "L1-P1" });
      return resumedEngine.state.v2Run.stepIndex;
    })()`);
    assert.equal(persistedStep, 1);
  });
});

test("v2 恢复后的检查题保留此前答错状态并据此排期", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate("__start(__makeMaterial())");
    await evaluate("__clickButton('继续')");
    await evaluate("__clickButton('继续')");
    await evaluate("document.querySelector('[data-original-option=\"0\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    assert.equal(
      await evaluate("window.__saved.progress.v2.points['L1-P1'].checks['L1-P1-Q1'].hadWrong"),
      true
    );

    await evaluate("__start(window.__saved, 'L1-P1')");
    assert.match(await evaluate("__text('#questionStem')"), /根细胞逆浓度梯度吸收钾离子/);
    await evaluate("document.querySelector('[data-original-option=\"1\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    await evaluate("__clickButton('继续下一小段', '.feedback-panel')");
    await evaluate("__clickButton('完成知识点', '.v2-lesson-nav')");
    await evaluate("new Promise((resolve) => setTimeout(resolve, 30))");

    const rating = await evaluate(`({
      count: window.__rates.length,
      value: window.__rates[0] && window.__rates[0].rating,
      hadWrong: window.__rates[0] && window.__rates[0].hadWrong
    })`);
    assert.deepEqual(rating, { count: 1, value: "Hard", hadWrong: true });
  });
});

test("v1 翻面后立即出题、即时反馈，并从已答到的下一题恢复", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate, send }) => {
    await evaluate(`(() => {
      const material = __makeMaterial();
      material.id = "v1-micro-flow-browser";
      material.title = "v1 微课流程";
      material.progress = { passed: [], pending: [], v1: null };
      material.data = {
        format: "bio-quest-v1",
        id: material.id,
        title: material.title,
        part: 1,
        total_parts: 1,
        levels: [{
          id: "L1",
          title: "微课关卡",
          type: "概念",
          goal: "验证讲解后立即检查",
          points: [{
            id: "L1-P1",
            name: "两段式微课",
            card: { front: "先观察运输方向。", back: "主动运输需要载体并消耗能量。", image: "" },
            hint: "",
            alt_explanation: "",
            questions: [{
              kind: "choice",
              role: "learn",
              stem: "第一题：主动运输是否需要载体？",
              image: "",
              options: ["需要", "不需要"],
              answer: 0,
              explain: "刚才的讲解明确指出需要载体。"
            }, {
              kind: "choice",
              role: "learn",
              stem: "第二题：主动运输是否消耗能量？",
              image: "",
              options: ["消耗", "不消耗"],
              answer: 0,
              explain: "刚才的讲解明确指出需要消耗能量。"
            }]
          }]
        }],
        final: [],
        summary_md: "",
        images: []
      };
      window.__v1FlowMaterial = material;
      __start(material, "L1-P1");
      return true;
    })()`);
    assert.ok(await evaluate("Boolean(document.querySelector('#flipCard'))"));
    await evaluate("document.querySelector('#cardFlipBtn').click()");
    await evaluate("__clickButton('读完，回答第 1 题')");
    assert.match(await evaluate("__text('#questionStem')"), /第一题/);
    assert.ok(await evaluate("Boolean(document.querySelector('.lesson-recap'))"));

    await evaluate("document.querySelector('[data-original-option=\"0\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    assert.match(await evaluate("__text('.feedback-panel')"), /正确/);
    assert.match(await evaluate("__text('.feedback-panel')"), /刚才的讲解明确指出需要载体/);
    assert.equal(await evaluate("document.querySelector('#submitAnswerBtn').disabled"), true);
    assert.equal(
      await evaluate("window.__saved.progress.v1.points['L1-P1'].questionIndex"),
      1
    );
    assert.equal(await evaluate("window.__rates.length"), 0);

    await send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    const mobileLayout = await evaluate(`(() => {
      const night = getComputedStyle(document.querySelector(".lesson-recap")).backgroundColor;
      document.documentElement.dataset.theme = "day";
      const day = getComputedStyle(document.querySelector(".lesson-recap")).backgroundColor;
      return {
        viewport: window.innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        night,
        day
      };
    })()`);
    assert.ok(mobileLayout.pageWidth <= mobileLayout.viewport + 1, JSON.stringify(mobileLayout));
    assert.notEqual(mobileLayout.night, mobileLayout.day);

    await evaluate("__start(window.__saved, 'L1-P1')");
    assert.equal(await evaluate("Boolean(document.querySelector('#flipCard'))"), false);
    assert.match(await evaluate("__text('#questionStem')"), /第二题/);
    await evaluate("document.querySelector('[data-original-option=\"0\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    await evaluate("__clickButton('完成本知识点', '.feedback-panel')");
    await evaluate("new Promise((resolve) => setTimeout(resolve, 30))");
    assert.equal(await evaluate("window.__rates.length"), 1);

    await evaluate("__start(window.__saved, 'L1-P1')");
    assert.equal(await evaluate("Boolean(document.querySelector('#flipCard'))"), true);
    assert.equal(await evaluate("window.__rates.length"), 1);
  });
});

test("v1 答错时保留原有补救流程并立即显示解释", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate(`(() => {
      const material = __makeMaterial();
      material.id = "v1-remedy-flow-browser";
      material.progress = { passed: [], pending: [], v1: null };
      material.data = {
        format: "bio-quest-v1",
        id: material.id,
        title: "v1 补救流程",
        part: 1,
        total_parts: 1,
        levels: [{
          id: "L1",
          title: "补救关卡",
          type: "概念",
          goal: "验证即时反馈",
          points: [{
            id: "L1-P1",
            name: "主动运输",
            card: { front: "观察浓度梯度。", back: "逆浓度梯度需要载体和能量。", image: "" },
            hint: "",
            alt_explanation: "",
            questions: [{
              kind: "choice",
              role: "learn",
              stem: "主动运输的关键条件是？",
              image: "",
              options: ["载体和能量", "只有水"],
              answer: 0,
              explain: "逆浓度梯度运输需要载体并消耗能量。"
            }, {
              kind: "judge",
              role: "remedy",
              stem: "主动运输可以逆浓度梯度进行。",
              image: "",
              answer: true,
              explain: "因此主动运输需要能量。"
            }]
          }]
        }],
        final: [],
        summary_md: "",
        images: []
      };
      __start(material, "L1-P1");
      document.querySelector('#cardFlipBtn').click();
      __clickButton('读完，回答第 1 题');
      return true;
    })()`);
    await evaluate("document.querySelector('[data-original-option=\"1\"]').click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    assert.match(await evaluate("__text('.feedback-panel')"), /还差一点/);
    assert.match(await evaluate("__text('.feedback-panel')"), /需要载体并消耗能量/);
    await evaluate("__clickButton('开始补救题', '.feedback-panel')");
    assert.match(await evaluate("__text('#questionStem')"), /主动运输可以逆浓度梯度/);
    assert.equal(await evaluate("window.__engine.state.pointRun.remedies.length"), 1);
  });
});

test("分步选择题内部一次只呈现当前小问", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    await evaluate(`(() => {
      __start(__makeMaterial());
      const question = {
        id: "step-question",
        kind: "steps",
        role: "learn",
        stem: "分步判断",
        image: "",
        scaffold: 2,
        steps: [
          { prompt: "第1小问", options: ["A1", "B1"], answer: 0, explain: "依据1" },
          { prompt: "第2小问", options: ["A2", "B2"], answer: 1, explain: "依据2" }
        ],
        explain: "总依据"
      };
      __engine.showQuestion(question, {
        point: { name: "分步测试" },
        level: { title: "测试关", type: "process" },
        material: __engine.state.material,
        contextLabel: "测试"
      });
    })()`);
    assert.equal(await evaluate("document.querySelectorAll('.step-block').length"), 1);
    await evaluate("Array.from(document.querySelectorAll('.step-block .option-button')).find((item) => item.textContent.includes('A1')).click()");
    await evaluate("document.querySelector('#submitAnswerBtn').click()");
    assert.equal(await evaluate("document.querySelectorAll('.step-block').length"), 1);
    assert.doesNotMatch(await evaluate("__text('.steps-shell')"), /第2小问/);
    assert.ok(await evaluate("Boolean(document.querySelector('#manualStepContinueBtn'))"));
  });
});

test("原十种题型仍通过现有组件渲染", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    const questions = [
      { kind: "choice", role: "learn", stem: "选择", image: "", options: ["A", "B"], answer: 0, explain: "" },
      { kind: "judge", role: "learn", stem: "判断", image: "", answer: true, explain: "" },
      { kind: "match", role: "learn", stem: "配对", image: "", pairs: [["A", "1"]], explain: "" },
      { kind: "classify", role: "learn", stem: "分类", image: "", buckets: ["甲"], items: [{ text: "A", bucket: "甲" }], explain: "" },
      { kind: "order", role: "learn", stem: "排序", image: "", steps: ["一", "二"], explain: "" },
      { kind: "fill", role: "learn", stem: "甲{{1}}乙", image: "", blanks: [{ answer: "乙", options: ["乙", "丙"] }], explain: "" },
      { kind: "table", role: "learn", stem: "表格", image: "", headers: ["项", "值"], rows: [["甲", { answer: "乙", options: ["乙", "丙"] }]], explain: "" },
      { kind: "steps", role: "learn", stem: "分步", image: "", scaffold: 1, steps: [{ prompt: "小问", options: ["甲", "乙"], answer: 0, explain: "" }], explain: "" },
      { kind: "tag", role: "learn", stem: "标记", image: "", tags: ["甲"], segments: [{ t: "A", tag: 0 }], explain: "" },
      { kind: "find_error", role: "learn", stem: "找错", image: "", steps: ["一", "二"], wrong: [0], explain: "" }
    ];
    const selectors = [
      ".option-list", ".judge-options", ".match-board", ".classify-list", ".order-pool",
      ".inline-select", ".answer-table", ".steps-shell", ".tag-passage", ".error-steps"
    ];
    await evaluate("__start(__makeMaterial())");
    for (let index = 0; index < questions.length; index += 1) {
      await evaluate(`__engine.showQuestion(${JSON.stringify(questions[index])}, {
        point: { name: "题型测试", hint: "", alt_explanation: "" },
        level: { title: "题型测试关", type: "concept" },
        material: __engine.state.material,
        contextLabel: "${index + 1}"
      })`);
      assert.equal(
        await evaluate(`Boolean(document.querySelector(${JSON.stringify(selectors[index])}))`),
        true,
        `${questions[index].kind} 没有走原渲染路径`
      );
    }
  });
});

test("实际导入会保存 v2、继续接受 v1，且无效覆盖不写库", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    const imported = await evaluate(`(async () => {
      await BioApp.Data.importData(JSON.parse(JSON.stringify(__sample)), "learn");
      const saved = await BioApp.DB.get("materials", __sample.id);
      return {
        format: saved.data.format,
        steps: saved.data.levels[0].points[0].lesson_steps.length
      };
    })()`);
    assert.deepEqual(imported, { format: "bio-quest-v2", steps: 4 });

    const legacy = {
      format: "bio-quest-v1",
      id: "legacy-import-browser",
      title: "旧 v1 导入",
      part: 1,
      total_parts: 1,
      levels: [{
        id: "L1",
        title: "旧关卡",
        type: "概念",
        goal: "验证旧资料",
        points: [{
          id: "L1-P1",
          name: "旧知识点",
          card: { front: "正面", back: "背面", image: "" },
          hint: "",
          alt_explanation: "",
          questions: [{
            kind: "judge",
            role: "learn",
            stem: "旧题",
            image: "",
            answer: true,
            explain: "旧讲解"
          }]
        }]
      }],
      final: [],
      summary_md: "",
      images: []
    };
    const legacySaved = await evaluate(`(async () => {
      await BioApp.Data.importData(${JSON.stringify(legacy)}, "learn");
      return (await BioApp.DB.get("materials", "legacy-import-browser")).data.format;
    })()`);
    assert.equal(legacySaved, "bio-quest-v1");

    const overwrite = await evaluate(`(async () => {
      const before = await BioApp.DB.get("materials", __sample.id);
      const bad = JSON.parse(JSON.stringify(__sample));
      bad.levels[0].points[0].lesson_steps[0].text = "不应写入的内容";
      bad.images = [];
      let message = "";
      try {
        await BioApp.Data.importData(bad, "learn");
      } catch (error) {
        message = error.message;
      }
      const after = await BioApp.DB.get("materials", __sample.id);
      return {
        message,
        unchanged: JSON.stringify(before) === JSON.stringify(after)
      };
    })()`);
    assert.match(overwrite.message, /lesson_steps\[0\]\.image/);
    assert.equal(overwrite.unchanged, true);
  });
});

test("v1 学习仍进入原翻卡界面", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate }) => {
    const opened = await evaluate(`(() => {
      const material = __makeMaterial();
      material.data = {
        format: "bio-quest-v1",
        id: "legacy-card-browser",
        title: "旧翻卡",
        part: 1,
        total_parts: 1,
        levels: [{
          id: "L1",
          title: "旧关卡",
          type: "概念",
          goal: "验证旧界面",
          points: [{
            id: "L1-P1",
            name: "旧知识点",
            card: { front: "旧正面", back: "旧背面", image: "" },
            hint: "",
            alt_explanation: "",
            questions: [{
              kind: "judge",
              role: "learn",
              stem: "旧题",
              image: "",
              answer: true,
              explain: "旧讲解"
            }]
          }]
        }],
        final: [],
        summary_md: "",
        images: []
      };
      __start(material, "L1-P1");
      return {
        card: Boolean(document.querySelector('#flipCard')),
        v2: Boolean(document.querySelector('.v2-lesson-card'))
      };
    })()`);
    assert.deepEqual(opened, { card: true, v2: false });
  });
});

test("v2 在手机宽度下正文、公式与按钮不横向溢出", { skip: !findBrowser() }, async () => {
  await runBrowserTest(async ({ evaluate, send }) => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await evaluate("__start(__makeMaterial())");
    const layout = await evaluate(`(() => {
      const navButtons = Array.from(document.querySelectorAll(".v2-lesson-nav button"));
      return {
        viewport: window.innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        buttons: navButtons.map((item) => {
          const rect = item.getBoundingClientRect();
          return { left: rect.left, right: rect.right, width: rect.width };
        })
      };
    })()`);
    assert.ok(layout.pageWidth <= layout.viewport + 1, JSON.stringify(layout));
    assert.ok(layout.buttons.length >= 3);
    layout.buttons.forEach((button) => {
      assert.ok(button.width > 0);
      assert.ok(button.left >= 0);
      assert.ok(button.right <= layout.viewport + 1);
    });

    await evaluate("__clickButton('继续')");
    await evaluate("__clickButton('继续')");
    const questionWidth = await evaluate("document.documentElement.scrollWidth");
    assert.ok(questionWidth <= 391, `题目页横向溢出：${questionWidth}`);
  });
});

test("养成四个页面与顶部钱包在 390px 下不横向溢出", { skip: !findBrowser() }, async () => {
  await runIndexBrowserTest(async ({ evaluate, send }) => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await evaluate("document.getElementById('petTopBtn').click()");
    const destinations = [
      ["pet", null],
      ["room", '[data-game-nav="room"]'],
      ["shop", '[data-game-nav="shop"]'],
      ["bag", '[data-game-nav="bag"]']
    ];
    for (const [name, selector] of destinations) {
      if (selector) {
        if (name === "bag") {
          await evaluate('document.querySelector(\'[data-game-nav="pet"]\').click()');
          await evaluate('document.querySelector(\'[data-game-nav="bag"]\').click()');
        } else {
          await evaluate(`document.querySelector('${selector}').click()`);
        }
      }
      const metrics = await evaluate(`(() => {
        const view = Array.from(document.querySelectorAll(".view")).find((element) => !element.classList.contains("is-hidden"));
        const wallet = document.getElementById("gameWallet");
        const walletRect = wallet.getBoundingClientRect();
        const mount = document.getElementById("${name}Mount");
        return {
          viewId: view ? view.id : "",
          viewport: window.innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          walletHidden: wallet.classList.contains("is-hidden"),
          walletWidth: walletRect.width,
          walletRight: walletRect.right,
          contentWidth: mount.getBoundingClientRect().width
        };
      })()`);
      assert.equal(metrics.viewId, `${name}View`, JSON.stringify(metrics));
      assert.equal(metrics.walletHidden, false, JSON.stringify(metrics));
      assert.ok(metrics.walletWidth > 0, JSON.stringify(metrics));
      assert.ok(metrics.walletRight <= metrics.viewport + 1, JSON.stringify(metrics));
      assert.ok(metrics.contentWidth <= metrics.viewport, JSON.stringify(metrics));
      assert.ok(
        metrics.pageWidth <= metrics.viewport + 1,
        `${name} 页面横向溢出：${JSON.stringify(metrics)}`
      );
    }
  });
});

test("完成 v2 检查题后钱包立即增加并出现奖励飘字", { skip: !findBrowser() }, async () => {
  const sample = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "bio-quest-v2-sample.json"), "utf8")
  );
  await runIndexBrowserTest(async ({ evaluate }) => {
    const initial = await evaluate(`(async () => {
      const imported = await BioApp.Data.importData(${JSON.stringify(sample)}, "learn");
      const material = imported.material;
      material.mode = "learn";
      material.studyMode = "learn";
      material.data.mode = "learn";
      await BioApp.DB.saveMaterial(material);
      const state = BioApp.App.state;
      state.activeMaterial = material;
      state.activeMaterialId = material.id;
      BioApp.GameUI.beginSession();
      state.engine.start({
        material,
        mode: "learn",
        startPointId: null,
        finalOnly: false,
        includeFinal: true
      });
      return {
        coin: document.querySelector('[data-wallet-currency="coin"] .wallet-amount').textContent,
        teach: Boolean(document.getElementById("v2NextBtn"))
      };
    })()`);
    assert.deepEqual(initial, { coin: "0", teach: true });

    await evaluate(`(() => {
      document.getElementById("v2NextBtn").click();
      document.getElementById("v2NextBtn").click();
      const correct = document.querySelector('#questionBody [data-original-option="1"]');
      if (!correct) throw new Error("没有找到 v2 检查题的正确选项");
      correct.click();
      document.getElementById("submitAnswerBtn").click();
    })()`);
    const result = await evaluate(`(() => ({
      coin: document.querySelector('[data-wallet-currency="coin"] .wallet-amount').textContent,
      feedbackCorrect: Boolean(document.querySelector("#feedbackSlot .feedback-panel.is-correct")),
      rewardFloat: Boolean(document.querySelector(".game-reward-float")),
      savedCorrect: BioApp.Game.getSave().knowledge[${JSON.stringify(sample.id + "::" + sample.levels[0].points[0].id)}].correct
    }))()`);
    assert.equal(result.coin, "5");
    assert.equal(result.feedbackCorrect, true);
    assert.equal(result.rewardFloat, true);
    assert.equal(result.savedCorrect, 1);

    const summary = await evaluate(`(async () => {
      document.querySelector("#feedbackSlot .feedback-panel button").click();
      document.getElementById("v2NextBtn").click();
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const panel = document.getElementById("v2SummaryGameRewards");
        if (panel && panel.textContent.includes("知识币")) {
          return panel.textContent.replace(/\\s+/g, " ").trim();
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return "";
    })()`);
    assert.match(summary, /本次收获/);
    assert.match(summary, /知识币/);
    assert.match(summary, /\+5/);
  });
});

test("新学模式重学会清空整份资料进度并重新作答检查题", { skip: !findBrowser() }, async () => {
  const sample = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "bio-quest-v2-sample.json"), "utf8")
  );
  await runIndexBrowserTest(async ({ evaluate }) => {
    const result = await evaluate(`(async () => {
      const imported = await BioApp.Data.importData(${JSON.stringify(sample)}, "learn");
      const material = imported.material;
      const pointId = material.data.levels[0].points[0].id;
      const questionId = material.data.levels[0].points[0].lesson_steps.find((step) => step.kind === "check").question_id;
      material.progress = {
        ...BioApp.Data.newProgress(),
        passed: [pointId],
        pending: [{ pointId, levelId: material.data.levels[0].id, levelIndex: 0, name: "旧待巩固", lastKind: "choice" }],
        v1: {
          currentPointId: pointId,
          points: { [pointId]: { stage: "done", questionIndex: 1, remedyIndex: 0, failedKind: "", attempt: { hadWrong: true } } },
          srsRecorded: [pointId]
        },
        v2: {
          currentPointId: pointId,
          points: { [pointId]: { stepIndex: 3, checks: { [questionId]: { status: "correct", attempts: 1, hadWrong: false } } } },
          srsRecorded: [pointId]
        }
      };
      await BioApp.DB.saveMaterial(material);
      const state = BioApp.App.state;
      state.activeMaterial = material;
      state.activeMaterialId = material.id;
      document.getElementById("courseStartLearnBtn").click();
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (state.engine.state) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const stored = await BioApp.DB.get("materials", material.id);
        if (stored && stored.progress && stored.progress.v2 && stored.progress.v2.points[pointId]) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const saved = await BioApp.DB.get("materials", material.id);
      document.getElementById("v2NextBtn").click();
      document.getElementById("v2NextBtn").click();
      return {
        duplicateRestartButton: Boolean(document.getElementById("courseRestartBtn")),
        passed: saved.progress.passed,
        pending: saved.progress.pending,
        hasV1Progress: Boolean(saved.progress.v1),
        stepIndex: state.engine.state.v2Run.stepIndex,
        checks: state.engine.state.v2Run.checks,
        questionVisible: Boolean(document.getElementById("questionStem")),
        completedCheckVisible: Boolean(document.querySelector(".v2-completed-check"))
      };
    })()`);

    assert.equal(result.duplicateRestartButton, false);
    assert.deepEqual(result.passed, []);
    assert.deepEqual(result.pending, []);
    assert.equal(result.hasV1Progress, false);
    assert.equal(result.stepIndex, 2);
    assert.deepEqual(result.checks, {});
    assert.equal(result.questionVisible, true);
    assert.equal(result.completedCheckVisible, false);
  });
});

test("商店购买、背包批量喂养、升级反馈与刷新后存档保留", { skip: !findBrowser() }, async () => {
  await runIndexBrowserTest(async ({ evaluate, send }) => {
    await evaluate(`(() => {
      for (let index = 0; index < 10; index += 1) {
        BioApp.Game.recordAnswer({
          materialId: "browser-seed",
          pointId: "point-" + index,
          questionId: "q-" + index,
          finalIndex: null,
          mode: "learn",
          source: "v1",
          correct: true
        });
      }
      document.getElementById("petTopBtn").click();
      document.querySelector('[data-game-nav="shop"]').click();
    })()`);
    const initialShop = await evaluate(`(() => ({
      wallet: document.querySelector('[data-wallet-currency="coin"] .wallet-amount').textContent,
      appleEnabled: !document.querySelector('[data-game-action="buy"][data-item-id="apple"]').disabled,
      lockedText: document.querySelector('.game-item-card [data-item-id="energy_bar"], .game-item-card .is-locked') ? document.querySelector('.game-item-card .is-locked').textContent.trim() : ""
    }))()`);
    assert.equal(initialShop.wallet, "50");
    assert.equal(initialShop.appleEnabled, true);
    assert.match(initialShop.lockedText, /Lv\.2 解锁/);

    await evaluate(`(() => {
      for (let index = 0; index < 10; index += 1) {
        const buy = document.querySelector('[data-game-action="buy"][data-item-id="apple"]');
        if (!buy) throw new Error("第 " + (index + 1) + " 次购买时找不到苹果");
        buy.click();
      }
      document.querySelector('[data-game-nav="bag"]').click();
    })()`);
    const bagBefore = await evaluate(`(() => {
      const row = document.querySelector('[data-bag-item="apple"]');
      return {
        row: Boolean(row),
        text: row ? row.textContent.replace(/\\s+/g, " ").trim() : "",
        batchCount: row && row.querySelector('[data-feed-count]:not([data-feed-count="1"])')
          ? row.querySelector('[data-feed-count]:not([data-feed-count="1"])').dataset.feedCount
          : ""
      };
    })()`);
    assert.equal(bagBefore.row, true);
    assert.match(bagBefore.text, /×10/);
    assert.equal(bagBefore.batchCount, "10");

    const afterFeed = await evaluate(`(() => {
      const batch = document.querySelector('[data-feed-count="10"]');
      batch.click();
      const save = BioApp.Game.getSave();
      return {
        str: save.attributes.str,
        level: save.level,
        inventoryEmpty: !save.inventory.apple,
        levelOverlay: Boolean(document.getElementById("gameLevelUpOverlay")),
        actionFloat: (() => {
          const floats = Array.from(document.querySelectorAll(".game-action-float"));
          return floats.length ? floats[floats.length - 1].textContent : "";
        })(),
        topLevel: document.getElementById("petTopLevel").textContent,
        emptyState: document.querySelector("#bagMount .game-empty")
          ? document.querySelector("#bagMount .game-empty").textContent.replace(/\\s+/g, " ").trim()
          : ""
      };
    })()`);
    assert.equal(afterFeed.str, 10);
    assert.equal(afterFeed.level, 2);
    assert.equal(afterFeed.inventoryEmpty, true);
    assert.equal(afterFeed.levelOverlay, true);
    assert.match(afterFeed.actionFloat, /体力 \+10/);
    assert.equal(afterFeed.topLevel, "Lv.2");
    assert.match(afterFeed.emptyState, /背包空空的/);

    await send("Page.reload", { ignoreCache: true });
    let restored = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        restored = await evaluate(`(() => {
          if (!window.BioApp || !BioApp.Game || !BioApp.Game.isAvailable()) return null;
          const save = BioApp.Game.getSave();
          return {
            str: save.attributes.str,
            level: save.level,
            coin: save.wallet.coin,
            topLevel: document.getElementById("petTopLevel").textContent,
            wallet: document.querySelector('[data-wallet-currency="coin"] .wallet-amount').textContent
          };
        })()`);
        if (restored) break;
      } catch (_) {
        // 页面重载期间执行上下文可能短暂失效。
      }
      await delay(50);
    }
    assert.deepEqual(restored, {
      str: 10,
      level: 2,
      coin: 0,
      topLevel: "Lv.2",
      wallet: "0"
    });
  });
});
