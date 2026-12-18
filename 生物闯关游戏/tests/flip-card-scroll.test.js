const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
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
  return browserCandidates.find((candidate) => fs.existsSync(candidate));
}

function measureFlipFaceAtScrollTop() {
  const browser = findBrowser();
  if (!browser) return null;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bioquest-flip-card-"));
  const fixturePath = path.join(tempDir, "fixture.html");
  const profilePath = path.join(tempDir, "profile");
  const stylesheet = pathToFileURL(path.join(__dirname, "..", "style.css")).href;
  const paragraphs = Array.from(
    { length: 18 },
    (_, index) => `<p>第 ${index + 1} 行文字用于制造卡片内部滚动。</p>`
  ).join("");

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <link rel="stylesheet" href="${stylesheet}">
  <style>
    body { margin: 0; }
    #fixture { width: 520px; height: 360px; }
    .learning-image { height: 180px; }
  </style>
</head>
<body>
  <div id="fixture" class="flip-card">
    <div id="face" class="flip-face flip-back">
      <span class="flip-label">BACK · 核对理解</span>
      <div class="rendered">${paragraphs}</div>
      <div><figure class="learning-image"></figure></div>
      <span class="flip-hint"><kbd>Enter</kbd> 开始做题</span>
    </div>
  </div>
  <pre id="probe-result">pending</pre>
  <script>
    const face = document.getElementById("face");
    face.scrollTop = 0;
    const firstChildTop = face.firstElementChild.getBoundingClientRect().top;
    const faceTop = face.getBoundingClientRect().top;
    document.getElementById("probe-result").textContent = JSON.stringify({
      firstChildTop,
      faceTop,
      scrollTop: face.scrollTop,
      scrollHeight: face.scrollHeight,
      clientHeight: face.clientHeight
    });
  </script>
</body>
</html>`;

  try {
    fs.writeFileSync(fixturePath, html);
    const output = execFileSync(browser, [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profilePath}`,
      "--dump-dom",
      pathToFileURL(fixturePath).href
    ], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    const match = output.match(/<pre id="probe-result">([^<]+)<\/pre>/);
    assert.ok(match, "浏览器没有返回卡片布局测量结果");
    return JSON.parse(match[1]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test("内部内容溢出时，滚到顶部可以看见卡片最上方文字", { skip: !findBrowser() }, () => {
  const layout = measureFlipFaceAtScrollTop();

  assert.ok(layout.scrollHeight > layout.clientHeight, "测试夹具应产生内部滚动");
  assert.equal(layout.scrollTop, 0);
  assert.ok(
    layout.firstChildTop >= layout.faceTop,
    `顶部文字被推到滚动起点之外：${JSON.stringify(layout)}`
  );
});
