(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;
  const DB = BioApp.DB;
  const Data = BioApp.Data;
  const Renderer = BioApp.Renderer;
  const Speech = BioApp.Speech;
  const SRS = BioApp.SRS;
  const USER_FONT_FAMILIES = { en: "UserFontEN", cn: "UserFontCN" };
  const FONT_EXTENSIONS = /\.(ttf|otf|woff2?|TTF|OTF|WOFF2?)$/;
  const ALLOWED_FONT_SIZES = [14, 16, 18, 20];

  const app = {
    materials: [],
    folders: [],
    selectedFolderId: "all",
    expandedFolders: new Set(),
    sidebarCollapsed: false,
    activeMaterialId: null,
    activeMaterial: null,
    activeView: "home",
    importMode: "learn",
    moveMaterialId: null,
    moveTargetFolderId: "__root__",
    memoryRaw: "",
    missingImageCounts: new Map(),
    dueCounts: new Map(),
    wrongItems: [],
    reviewContext: null,
    speechAutoRead: false,
    fontFaces: { en: null, cn: null },
    fontRecords: new Map(),
    floatingMenu: null,
    engine: null,
    promptResolver: null,
    confirmResolver: null,
    progressSaveTimer: null,
    gameReady: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(message, type, duration) {
    const region = $("toastRegion");
    if (!region) return;
    const toast = document.createElement("div");
    toast.className = `toast ${type || "info"}`;
    const text = document.createElement("span");
    text.textContent = message;
    toast.appendChild(text);
    region.appendChild(toast);
    window.setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(6px)";
      window.setTimeout(() => toast.remove(), 180);
    }, duration || 3800);
  }

  function showModal(id) {
    const modal = $(id);
    if (!modal) return;
    $("modalBackdrop").classList.remove("is-hidden");
    $("modalBackdrop").setAttribute("aria-hidden", "false");
    modal.classList.remove("is-hidden");
    const focusTarget = modal.querySelector("input:not([type=hidden]), textarea, button");
    window.setTimeout(() => {
      if (focusTarget) focusTarget.focus();
    }, 20);
  }

  function hideModal(id) {
    const modal = $(id);
    if (!modal) return;
    modal.classList.add("is-hidden");
    if (!document.querySelector(".modal:not(.is-hidden)")) {
      $("modalBackdrop").classList.add("is-hidden");
      $("modalBackdrop").setAttribute("aria-hidden", "true");
    }
    if (id === "promptModal" && app.promptResolver) {
      app.promptResolver(null);
      app.promptResolver = null;
    }
    if (id === "confirmModal" && app.confirmResolver) {
      app.confirmResolver(false);
      app.confirmResolver = null;
    }
  }

  function closeAllModals() {
    document.querySelectorAll(".modal:not(.is-hidden)").forEach((modal) => hideModal(modal.id));
  }

  function askForText(title, message, value) {
    if (app.promptResolver) app.promptResolver(null);
    $("promptModalTitle").textContent = title;
    $("promptModalMessage").textContent = message;
    $("promptModalInput").value = value || "";
    showModal("promptModal");
    return new Promise((resolve) => {
      app.promptResolver = resolve;
      window.setTimeout(() => {
        const input = $("promptModalInput");
        input.focus();
        input.select();
      }, 20);
    });
  }

  function confirmAction(title, message, okLabel, danger) {
    if (app.confirmResolver) app.confirmResolver(false);
    $("confirmModalTitle").textContent = title;
    $("confirmModalMessage").textContent = message;
    $("confirmModalOk").textContent = okLabel || "确认";
    $("confirmModal").classList.toggle("is-danger", Boolean(danger));
    showModal("confirmModal");
    return new Promise((resolve) => {
      app.confirmResolver = resolve;
    });
  }

  function closeFloatingMenu() {
    if (app.floatingMenu) {
      app.floatingMenu.remove();
      app.floatingMenu = null;
    }
  }

  function showFloatingMenu(anchor, title, items) {
    closeFloatingMenu();
    const menu = document.createElement("div");
    menu.className = "floating-menu";
    menu.setAttribute("role", "menu");
    const heading = document.createElement("div");
    heading.className = "floating-menu-title";
    heading.textContent = title;
    menu.appendChild(heading);
    items.forEach((item) => {
      if (item.separator) {
        const separator = document.createElement("div");
        separator.className = "floating-menu-separator";
        menu.appendChild(separator);
        return;
      }
      const buttonElement = document.createElement("button");
      buttonElement.type = "button";
      buttonElement.className = `floating-menu-item${item.danger ? " danger" : ""}`;
      buttonElement.setAttribute("role", "menuitem");
      buttonElement.textContent = item.label;
      buttonElement.addEventListener("click", () => {
        closeFloatingMenu();
        item.action();
      });
      menu.appendChild(buttonElement);
    });
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth));
    const top = Math.min(window.innerHeight - menu.offsetHeight - 8, rect.bottom + 5);
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    app.floatingMenu = menu;
  }

  function normalizedTitle(value) {
    return String(value || "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
  }

  function folderChildren(parentId) {
    return app.folders.filter((folder) => (folder.parentId || null) === (parentId || null));
  }

  function folderDirectMaterials(folderId) {
    return app.materials.filter((material) => (material.folderId || null) === (folderId || null));
  }

  function folderById(folderId) {
    return app.folders.find((folder) => folder.id === folderId) || null;
  }

  function folderSubtreeIds(folderId) {
    if (!folderId) return [];
    const ids = [folderId];
    const queue = [folderId];
    while (queue.length) {
      const parentId = queue.shift();
      folderChildren(parentId).forEach((folder) => {
        if (!ids.includes(folder.id)) {
          ids.push(folder.id);
          queue.push(folder.id);
        }
      });
    }
    return ids;
  }

  function folderPath(folderId) {
    const names = [];
    const seen = new Set();
    let current = folderById(folderId);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parentId ? folderById(current.parentId) : null;
    }
    return names.length ? names.join(" / ") : "根目录";
  }

  function materialMode(material) {
    const mode = material && (material.mode || material.studyMode || (material.data && material.data.mode));
    return mode === "review" ? "review" : "learn";
  }

  function expandAncestors(folderId) {
    const seen = new Set();
    let current = folderById(folderId);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.parentId) app.expandedFolders.add(current.parentId);
      current = current.parentId ? folderById(current.parentId) : null;
    }
  }

  function persistFolderUiState() {
    DB.setSetting("expandedFolders", Array.from(app.expandedFolders)).catch(() => {});
    DB.setSetting("sidebarCollapsed", app.sidebarCollapsed).catch(() => {});
  }

  function copyPlainText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const succeeded = document.execCommand("copy");
      textarea.remove();
      if (succeeded) resolve();
      else reject(new Error("复制失败"));
    });
  }

  function showView(name) {
    [
      "homeView", "courseView", "mistakesView", "petView", "roomView",
      "shopView", "bagView", "engineView"
    ].forEach((id) => {
      $(id).classList.toggle("is-hidden", id !== `${name}View`);
    });
    app.activeView = name;
    if (window.innerWidth < 1080) $("sidebar").classList.remove("is-open");
    if (BioApp.GameUI && typeof BioApp.GameUI.render === "function") {
      BioApp.GameUI.render(name);
    }
  }

  function ensureSidebarSettingsButton() {
    const footer = document.querySelector(".sidebar-footer");
    if (!footer || $("#sidebarSettingsBtn")) return;
    const settings = document.createElement("button");
    settings.id = "sidebarSettingsBtn";
    settings.type = "button";
    settings.className = "sidebar-footer-button";
    settings.innerHTML = "<span>⚙ 设置</span><span class=\"tiny-arrow\">→</span>";
    footer.prepend(settings);
  }

  function formatDateTime(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return "尚未备份";
    return date.toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function fontStateLabel(kind) {
    const row = app.fontRecords.get(kind);
    return row ? row.name || "已上传" : "使用默认字体";
  }

  function renderSettingsPanel() {
    const modal = $("settingsModal");
    const body = modal && modal.querySelector(".modal-body");
    if (!body) return;
    const currentTheme = document.documentElement.dataset.theme === "day" ? "day" : "night";
    const currentSize = Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--reading-size"))) || 16;
    const speechSupported = Speech.supported();
    const speechAutoRead = Speech.isAutoRead();
    body.innerHTML = `
      <section class="settings-section">
        <p class="eyebrow">APPEARANCE</p>
        <h3>外观与阅读</h3>
        <div class="setting-row">
          <div><strong>主题</strong><p>低饱和夜间蓝或柔和日间主题</p></div>
          <div class="segmented-control">
            <button type="button" data-theme-choice="night" class="${currentTheme === "night" ? "is-active" : ""}">夜间</button>
            <button type="button" data-theme-choice="day" class="${currentTheme === "day" ? "is-active" : ""}">日间</button>
          </div>
        </div>
        <div class="setting-row column">
          <div><strong>正文字号</strong><p>当前 <span id="fontSizeValue">${currentSize}</span> px</p></div>
          <div class="segmented-control font-size-control">
            ${ALLOWED_FONT_SIZES.map((size) => `
              <button type="button" data-font-size-choice="${size}" class="${currentSize === size ? "is-active" : ""}">${size === 14 ? "小" : size === 16 ? "中" : size === 18 ? "大" : "特大"} ${size}</button>
            `).join("")}
          </div>
        </div>
        <div class="setting-row">
          <div>
            <strong>卡片朗读</strong>
            <p>${speechSupported ? "进入知识卡或学习步骤时自动朗读，也可在卡片内手动播放" : "当前浏览器不支持语音朗读"}</p>
          </div>
          <label class="speech-toggle${speechSupported ? "" : " is-disabled"}">
            <input id="speechAutoReadToggle" type="checkbox"${speechAutoRead ? " checked" : ""}${speechSupported ? "" : " disabled"}>
            <span>自动朗读</span>
          </label>
        </div>
      </section>

      <section class="settings-section">
        <p class="eyebrow">CUSTOM FONTS</p>
        <h3>自定义中英文字体</h3>
        <div class="font-upload-card">
          <div class="font-upload-head">
            <div><strong>英文字体</strong><p id="fontEnStatus">${Renderer.escapeHtml(fontStateLabel("en"))}</p></div>
            <button class="button button-secondary compact" type="button" data-font-upload="en">上传字体</button>
          </div>
          <div class="font-actions">
            <button class="text-button" type="button" data-font-reset="en">恢复默认</button>
          </div>
          <input class="is-hidden" id="fontFileEn" type="file" accept=".ttf,.otf,.woff,.woff2">
        </div>
        <div class="font-upload-card">
          <div class="font-upload-head">
            <div><strong>中文字体</strong><p id="fontCnStatus">${Renderer.escapeHtml(fontStateLabel("cn"))}</p></div>
            <button class="button button-secondary compact" type="button" data-font-upload="cn">上传字体</button>
          </div>
          <div class="font-actions">
            <button class="text-button" type="button" data-font-reset="cn">恢复默认</button>
          </div>
          <input class="is-hidden" id="fontFileCn" type="file" accept=".ttf,.otf,.woff,.woff2">
        </div>
        <p class="form-note">支持 TTF、OTF、WOFF、WOFF2。字体只保存在本机 IndexedDB 中。</p>
      </section>

      <section class="settings-section">
        <p class="eyebrow">BACKUP</p>
        <h3>全量数据备份与恢复</h3>
        <label class="checkbox-row">
          <input id="includeBackupImages" type="checkbox" checked>
          <span>导出时包含图片（文件会更大）</span>
        </label>
        <div class="backup-status-row">
          <span>上次备份</span>
          <strong id="backupLastAt">加载中…</strong>
        </div>
        <div class="backup-actions">
          <button id="exportBackupBtn" class="button button-primary" type="button">导出全部数据</button>
          <button id="importBackupBtn" class="button button-secondary" type="button">导入备份恢复</button>
          <input id="backupFileInput" type="file" accept=".json,application/json" hidden>
        </div>
        <div id="settingsProgress" class="inline-feedback is-hidden" role="status"></div>
      </section>
    `;
    refreshBackupStatusLabel();
  }

  function showSettingsProgress(message, type) {
    const element = $("settingsProgress");
    if (!element) return;
    element.className = `inline-feedback ${type || "info"}`;
    element.textContent = message;
    element.classList.remove("is-hidden");
  }

  function hideSettingsProgress() {
    const element = $("settingsProgress");
    if (!element) return;
    element.className = "inline-feedback is-hidden";
    element.textContent = "";
  }

  async function openSettings() {
    renderSettingsPanel();
    showModal("settingsModal");
    await refreshBackupStatusLabel();
  }

  function clearCustomFontFaces() {
    ["en", "cn"].forEach((kind) => {
      const face = app.fontFaces[kind];
      if (face) {
        try { document.fonts.delete(face); } catch (_) { /* no-op */ }
      }
      app.fontFaces[kind] = null;
    });
    app.fontRecords.clear();
  }

  async function activateStoredFont(row) {
    if (!row || !USER_FONT_FAMILIES[row.key] || !row.buffer) return;
    if (!window.FontFace || !document.fonts) {
      throw new Error("当前浏览器不支持 FontFace，无法加载自定义字体。");
    }
    const face = new FontFace(USER_FONT_FAMILIES[row.key], row.buffer, {
      display: "swap",
      weight: "100 900"
    });
    await face.load();
    const previous = app.fontFaces[row.key];
    document.fonts.add(face);
    if (previous) {
      try { document.fonts.delete(previous); } catch (_) { /* no-op */ }
    }
    app.fontFaces[row.key] = face;
    app.fontRecords.set(row.key, { key: row.key, name: row.name || "已上传字体" });
  }

  async function loadStoredFonts(clearFirst) {
    if (clearFirst) clearCustomFontFaces();
    const rows = await DB.getAll("fonts");
    for (const row of rows) {
      try {
        await activateStoredFont(row);
      } catch (error) {
        console.warn("自定义字体加载失败", row, error);
      }
    }
    $("fontEnStatus") && ($("fontEnStatus").textContent = fontStateLabel("en"));
    $("fontCnStatus") && ($("fontCnStatus").textContent = fontStateLabel("cn"));
  }

  async function uploadUserFont(kind, file) {
    if (!file) return;
    if (!FONT_EXTENSIONS.test(file.name)) {
      showToast("请选择 .ttf、.otf、.woff 或 .woff2 字体文件。", "error", 5200);
      return;
    }
    const trigger = document.querySelector(`[data-font-upload="${kind}"]`);
    const previousText = trigger ? trigger.textContent : "";
    if (trigger) {
      trigger.disabled = true;
      trigger.textContent = "正在加载…";
    }
    showSettingsProgress(`正在读取并注册${kind === "en" ? "英文" : "中文"}字体…`, "info");
    try {
      const buffer = await file.arrayBuffer();
      const row = {
        key: kind,
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        buffer,
        updatedAt: new Date().toISOString()
      };
      await activateStoredFont(row);
      await DB.put("fonts", row);
      renderSettingsPanel();
      showSettingsProgress(`${kind === "en" ? "英文" : "中文"}字体已应用并保存。`, "success");
      showToast("自定义字体已应用。", "success");
    } catch (error) {
      console.error(error);
      try { await loadStoredFonts(true); } catch (_) { /* keep the visible error */ }
      if (trigger) {
        trigger.disabled = false;
        trigger.textContent = previousText;
      }
      showSettingsProgress(`字体加载失败：${error.message || "文件格式可能不受支持"}`, "error");
      showToast("字体加载失败，原有字体未受影响。", "error", 6000);
    } finally {
      const input = $(kind === "en" ? "fontFileEn" : "fontFileCn");
      if (input) input.value = "";
    }
  }

  async function resetUserFont(kind) {
    const label = kind === "en" ? "英文" : "中文";
    try {
      const face = app.fontFaces[kind];
      if (face) document.fonts.delete(face);
      app.fontFaces[kind] = null;
      app.fontRecords.delete(kind);
      await DB.delete("fonts", kind);
      renderSettingsPanel();
      showSettingsProgress(`${label}字体已恢复默认。`, "success");
      showToast(`${label}字体已恢复默认。`, "success");
    } catch (error) {
      console.error(error);
      showToast(`恢复字体失败：${error.message}`, "error", 6000);
    }
  }

  async function refreshBackupStatusLabel() {
    const element = $("backupLastAt");
    if (!element) return;
    const lastBackupAt = await DB.getSetting("lastBackupAt", "");
    element.textContent = formatDateTime(lastBackupAt);
  }

  function dismissBackupBanner() {
    const banner = $("backupReminderBanner");
    if (banner) banner.remove();
  }

  function showBackupBanner() {
    dismissBackupBanner();
    const banner = document.createElement("div");
    banner.id = "backupReminderBanner";
    banner.className = "backup-banner";
    const text = document.createElement("p");
    text.textContent = "已经超过 7 天没备份学习数据啦，建议立即备份以防浏览器清理缓存";
    const actions = document.createElement("div");
    actions.className = "backup-banner-actions";
    const nowButton = document.createElement("button");
    nowButton.type = "button";
    nowButton.className = "button button-primary compact";
    nowButton.textContent = "立即备份";
    nowButton.addEventListener("click", () => exportAllData(nowButton));
    const laterButton = document.createElement("button");
    laterButton.type = "button";
    laterButton.className = "button button-ghost compact";
    laterButton.textContent = "稍后提醒";
    laterButton.addEventListener("click", async () => {
      const until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await DB.setSetting("backupReminderSnoozeUntil", until);
      dismissBackupBanner();
      showToast("好的，明天再提醒你备份。", "info");
    });
    actions.appendChild(nowButton);
    actions.appendChild(laterButton);
    banner.appendChild(text);
    banner.appendChild(actions);
    const workspace = document.querySelector(".workspace");
    const main = $("mainContent");
    workspace.insertBefore(banner, main);
  }

  async function checkBackupReminder() {
    const [lastBackupAt, snoozedUntil] = await Promise.all([
      DB.getSetting("lastBackupAt", ""),
      DB.getSetting("backupReminderSnoozeUntil", "")
    ]);
    if (!lastBackupAt || Number.isNaN(Date.parse(lastBackupAt))) {
      await DB.setSetting("lastBackupAt", new Date().toISOString());
      refreshBackupStatusLabel();
      return;
    }
    if (!app.materials.length) return;
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    const oldEnough = Date.now() - Date.parse(lastBackupAt) > sevenDays;
    const snoozed = snoozedUntil && Date.parse(snoozedUntil) > Date.now();
    if (oldEnough && !snoozed) showBackupBanner();
  }

  function downloadJsonFile(value, filename) {
    const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function exportAllData(trigger) {
    const includeImages = $("includeBackupImages")
      ? $("includeBackupImages").checked
      : true;
    const button = trigger && trigger.tagName === "BUTTON" ? trigger : $("exportBackupBtn");
    const oldText = button ? button.textContent : "";
    if (button) {
      button.disabled = true;
      button.textContent = "正在打包…";
    }
    showSettingsProgress("正在读取全部资料、复习记录和设置…", "info");
    try {
      const backup = await BioApp.Backup.export({ includeImages });
      downloadJsonFile(backup, `BioQuest_backup_${SRS.today()}.json`);
      const now = new Date().toISOString();
      await DB.setSetting("lastBackupAt", now);
      await DB.setSetting("backupReminderSnoozeUntil", "");
      if ($("backupLastAt")) $("backupLastAt").textContent = formatDateTime(now);
      dismissBackupBanner();
      showSettingsProgress("备份文件已下载。", "success");
      showToast("全量备份已导出。", "success");
    } catch (error) {
      console.error(error);
      showSettingsProgress(`备份失败：${error.message || "未知错误"}`, "error");
      showToast("备份导出失败，请检查浏览器存储权限。", "error", 6000);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = oldText || "导出全部数据";
      }
    }
  }

  async function importBackupFile(file) {
    if (!file) return;
    const button = $("importBackupBtn");
    const input = $("backupFileInput");
    if (button) {
      button.disabled = true;
      button.textContent = "正在读取…";
    }
    showSettingsProgress("正在校验备份文件…", "info");
    try {
      const text = await file.text();
      const backup = Data.parseJsonDocument(text);
      if (!backup || backup.format !== "bio-quest-backup-v1") {
        throw new Error("这不是有效的 BioQuest 备份文件。");
      }
      const confirmed = await confirmAction(
        "恢复全部数据",
        "这会覆盖当前资料库、学习进度、复习记录、设置和自定义字体，且无法撤销。确定继续吗？",
        "覆盖恢复",
        true
      );
      if (!confirmed) {
        showSettingsProgress("已取消恢复，当前数据没有变化。", "info");
        return;
      }
      if (button) button.textContent = "正在恢复…";
      const counts = await BioApp.Backup.import(backup);
      if (app.engine && app.engine.state) app.engine.stop(false);
      app.reviewContext = null;
      app.activeMaterialId = null;
      app.activeMaterial = null;
      app.selectedFolderId = "all";
      clearCustomFontFaces();
      const [theme, fontSize, speechAutoRead, expandedFolders, collapsed] = await Promise.all([
        DB.getSetting("theme", "night"),
        DB.getSetting("fontSize", 16),
        DB.getSetting("speechAutoRead", false),
        DB.getSetting("expandedFolders", []),
        DB.getSetting("sidebarCollapsed", false)
      ]);
      applyTheme(theme);
      applyFontSize(fontSize);
      applySpeechAutoRead(speechAutoRead);
      app.expandedFolders = new Set(Array.isArray(expandedFolders) ? expandedFolders : []);
      setSidebarCollapsed(Boolean(collapsed));
      await loadStoredFonts();
      await loadLibrary();
      renderSettingsPanel();
      hideModal("settingsModal");
      showView("home");
      showToast(`恢复完成：${counts.materials} 份资料、${counts.srs} 条复习记录、${counts.fonts} 个自定义字体。`, "success", 6500);
      checkBackupReminder();
    } catch (error) {
      console.error(error);
      showSettingsProgress(`恢复失败：${error.message || "文件内容无效"}`, "error");
      showToast("备份恢复失败，当前数据未被改动。", "error", 6500);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = "导入备份恢复";
      }
      if (input) input.value = "";
    }
  }

  function materialStats(material) {
    const levels = material && material.data && material.data.levels || [];
    let points = 0;
    let questions = 0;
    levels.forEach((level) => {
      points += (level.points || []).length;
      (level.points || []).forEach((point) => {
        questions += (point.questions || []).length;
      });
    });
    questions += (material && material.data && material.data.final || []).length;
    const passed = new Set(material && material.progress && material.progress.passed || []);
    const passedCount = levels.reduce((sum, level) => {
      return sum + (level.points || []).filter((point) => passed.has(point.id)).length;
    }, 0);
    const passedLevels = levels.filter((level) =>
      (level.points || []).length > 0 && (level.points || []).every((point) => passed.has(point.id))
    ).length;
    let firstUnpassedPointId = null;
    levels.some((level) => (level.points || []).some((point) => {
      if (!passed.has(point.id)) {
        firstUnpassedPointId = point.id;
        return true;
      }
      return false;
    }));
    return {
      levels: levels.length,
      points,
      questions,
      passed: passedCount,
      passedLevels,
      firstUnpassedPointId,
      due: app.dueCounts.get(material.id) || 0,
      percent: points ? Math.round((passedCount / points) * 100) : 0
    };
  }

  function materialPartLabel(material) {
    const data = material.data || {};
    if (!data.total_parts || data.total_parts <= 1) return "完整资料";
    return `第 ${data.part || 1} / ${data.total_parts} 部分`;
  }

  function filterMaterials() {
    if (app.selectedFolderId === "all") return app.materials;
    return app.materials.filter((material) => material.folderId === app.selectedFolderId);
  }

  async function loadLibrary(options) {
    const [materials, folders] = await Promise.all([
      DB.getMaterials(),
      DB.getFolders()
    ]);
    app.materials = materials;
    app.folders = folders;
    if (app.activeMaterialId) {
      const latest = materials.find((material) => material.id === app.activeMaterialId);
      if (latest) app.activeMaterial = latest;
    }
    await Promise.all([
      refreshMissingBadge(false),
      refreshReviewDashboard(false)
    ]);
    renderFolderTree();
    renderSidebarMaterials();
    renderHome();
    if (options && options.renderCourse && app.activeMaterial) renderCourse(app.activeMaterial);
    if (app.activeView === "mistakes") renderMistakesView();
  }

  function renderFolderTree() {
    const tree = $("folderTree");
    tree.replaceChildren();
    $("folderHint").textContent = String(app.folders.length);
    const allButton = document.createElement("button");
    allButton.type = "button";
    allButton.className = `folder-item${app.selectedFolderId === "all" ? " is-active" : ""}`;
    allButton.dataset.folderId = "all";
    const icon = document.createElement("span");
    icon.className = "folder-icon";
    icon.textContent = "▣";
    const label = document.createElement("span");
    label.className = "folder-label";
    label.textContent = "全部资料";
    allButton.appendChild(icon);
    allButton.appendChild(label);
    allButton.addEventListener("click", () => {
      app.selectedFolderId = "all";
      closeFloatingMenu();
      renderFolderTree();
      renderSidebarMaterials();
    });
    tree.appendChild(allButton);

    const folderList = document.createElement("div");
    folderList.className = "folder-tree-list";
    tree.appendChild(folderList);
    const seen = new Set();
    const folderIds = new Set(app.folders.map((folder) => folder.id));
    const roots = app.folders.filter((folder) => !folder.parentId || !folderIds.has(folder.parentId));

    const renderNode = (folder, depth) => {
      if (!folder || seen.has(folder.id)) return;
      seen.add(folder.id);
      const children = folderChildren(folder.id);
      const materials = folderDirectMaterials(folder.id);
      const subtreeIds = new Set(folderSubtreeIds(folder.id));
      const dueForFolder = app.materials
        .filter((material) => subtreeIds.has(material.folderId))
        .reduce((sum, material) => sum + (app.dueCounts.get(material.id) || 0), 0);
      const wrapper = document.createElement("div");
      wrapper.className = "folder-node";
      const row = document.createElement("div");
      row.className = `folder-item${app.selectedFolderId === folder.id ? " is-active" : ""}`;
      row.dataset.folderId = folder.id;
      row.style.setProperty("--tree-depth", String(depth));
      row.tabIndex = 0;
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-expanded", String(app.expandedFolders.has(folder.id)));

      const twisty = document.createElement("button");
      twisty.type = "button";
      twisty.className = "folder-twisty";
      twisty.textContent = children.length ? (app.expandedFolders.has(folder.id) ? "▾" : "▸") : "·";
      twisty.setAttribute("aria-label", `${app.expandedFolders.has(folder.id) ? "收起" : "展开"}${folder.name}`);
      twisty.disabled = !children.length;
      if (!children.length) twisty.style.visibility = "hidden";
      twisty.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!children.length) return;
        if (app.expandedFolders.has(folder.id)) app.expandedFolders.delete(folder.id);
        else app.expandedFolders.add(folder.id);
        persistFolderUiState();
        renderFolderTree();
      });

      const folderIcon = document.createElement("span");
      folderIcon.className = "folder-icon";
      folderIcon.textContent = app.expandedFolders.has(folder.id) && children.length ? "▣" : "□";
      const folderLabel = document.createElement("span");
      folderLabel.className = "folder-label";
      folderLabel.textContent = folder.name;
      const meta = document.createElement("span");
      meta.className = "folder-meta";
      const metaParts = [];
      if (children.length) metaParts.push(`${children.length} 夹`);
      if (materials.length) metaParts.push(`${materials.length} 份`);
      if (dueForFolder) metaParts.push(`复习 ${dueForFolder}`);
      meta.textContent = metaParts.join(" · ");
      const more = document.createElement("button");
      more.type = "button";
      more.className = "folder-more";
      more.textContent = "⋯";
      more.setAttribute("aria-label", `${folder.name}的文件夹操作`);
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        showFolderMenu(folder, more);
      });

      row.appendChild(twisty);
      row.appendChild(folderIcon);
      row.appendChild(folderLabel);
      row.appendChild(meta);
      row.appendChild(more);
      wrapper.appendChild(row);

      const selectFolder = () => {
        app.selectedFolderId = folder.id;
        expandAncestors(folder.id);
        renderFolderTree();
        renderSidebarMaterials();
        closeFloatingMenu();
      };
      row.addEventListener("click", selectFolder);
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectFolder();
        }
      });

      if (children.length && app.expandedFolders.has(folder.id)) {
        const childWrap = document.createElement("div");
        childWrap.className = "folder-children";
        children
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
          .forEach((child) => renderNode(child, depth + 1));
        children
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
          .forEach((child) => {
            const childRow = folderList.querySelector(`[data-folder-id="${CSS.escape(child.id)}"]`);
            if (childRow) childWrap.appendChild(childRow.parentElement);
          });
        wrapper.appendChild(childWrap);
      }
      folderList.appendChild(wrapper);
    };

    roots
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      .forEach((folder) => renderNode(folder, 0));
  }

  function renderSidebarMaterials() {
    const list = $("libraryList");
    const filtered = filterMaterials();
    $("materialCount").textContent = String(filtered.length);
    list.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "library-empty";
      empty.textContent = app.materials.length ? "这个文件夹还没有资料。" : "还没有导入资料。";
      list.appendChild(empty);
      return;
    }

    filtered.forEach((material) => {
      const stats = materialStats(material);
      const missing = app.missingImageCounts.get(material.id) || 0;
      const item = document.createElement("div");
      item.className = `material-card${material.id === app.activeMaterialId ? " is-active" : ""}`;
      item.dataset.materialId = material.id;
      const head = document.createElement("div");
      head.className = "material-card-head";
      const title = document.createElement("button");
      title.type = "button";
      title.className = "material-card-title";
      title.textContent = material.title || material.data.title || "未命名资料";
      title.addEventListener("click", () => openMaterial(material.id));
      const kebab = document.createElement("button");
      kebab.type = "button";
      kebab.className = "icon-button material-kebab";
      kebab.textContent = "⋯";
      kebab.setAttribute("aria-label", `${title.textContent}的资料操作`);
      kebab.addEventListener("click", (event) => {
        event.stopPropagation();
        showMaterialMenu(material, kebab);
      });
      head.appendChild(title);
      head.appendChild(kebab);
      item.appendChild(head);

      const meta = document.createElement("div");
      meta.className = "material-meta";
      const levelBadge = document.createElement("span");
      levelBadge.className = "material-stat acc";
      levelBadge.textContent = `${stats.passedLevels}/${stats.levels} 关`;
      const dueBadge = document.createElement("span");
      dueBadge.className = "material-stat";
      dueBadge.textContent = `待复习 ${stats.due}`;
      meta.appendChild(levelBadge);
      meta.appendChild(dueBadge);
      if (missing) {
        const missingBadge = document.createElement("button");
        missingBadge.type = "button";
        missingBadge.className = "material-stat warn";
        missingBadge.textContent = `缺图 ${missing}`;
        missingBadge.addEventListener("click", (event) => {
          event.stopPropagation();
          openMissingImages(material.id);
        });
        meta.appendChild(missingBadge);
      }
      item.appendChild(meta);

      const progress = document.createElement("div");
      progress.className = "material-progress";
      const fill = document.createElement("i");
      fill.style.width = `${stats.percent}%`;
      progress.appendChild(fill);
      item.appendChild(progress);
      item.addEventListener("click", (event) => {
        if (event.target.closest("button")) return;
        openMaterial(material.id);
      });
      list.appendChild(item);
    });
  }

  function showFolderMenu(folder, anchor) {
    const expanded = app.expandedFolders.has(folder.id);
    const children = folderChildren(folder.id);
    showFloatingMenu(anchor, `文件夹 · ${folder.name}`, [
      {
        label: expanded ? "收起子文件夹" : "展开子文件夹",
        action: () => {
          if (expanded) app.expandedFolders.delete(folder.id);
          else app.expandedFolders.add(folder.id);
          persistFolderUiState();
          renderFolderTree();
        }
      },
      { label: "＋ 新建子文件夹", action: () => createFolder(folder.id) },
      { label: "重命名", action: () => renameFolder(folder) },
      { label: "复习此文件夹（含子文件夹）", action: () => reviewFolder(folder.id) },
      { separator: true },
      { label: "删除文件夹", danger: true, action: () => deleteFolder(folder) }
    ].filter((item) => item.separator || item.label !== "收起子文件夹" || children.length));
  }

  function showMaterialMenu(material, anchor) {
    const stats = materialStats(material);
    showFloatingMenu(anchor, material.title || "资料操作", [
      {
        label: stats.firstUnpassedPointId ? "继续学习" : "开始闯关",
        action: () => continueMaterial(material)
      },
      { label: "缺图管理", action: () => openMissingImages(material.id) },
      { label: "移动到…", action: () => openFolderPicker(material) },
      { label: "查看必背清单", action: () => openMemoryList(material) },
      { separator: true },
      { label: "删除资料", danger: true, action: () => deleteMaterial(material) }
    ]);
  }

  async function continueMaterial(material) {
    const stats = materialStats(material);
    await openMaterial(material.id);
    await startEngine(
      app.activeMaterial || material,
      materialMode(material),
      stats.firstUnpassedPointId,
      false
    );
  }

  async function reviewFolder(folderId) {
    const folder = folderById(folderId);
    if (!folder) return;
    if (typeof app.reviewFolderHandler === "function") {
      await app.reviewFolderHandler(folder, app);
      return;
    }
    await startFolderReview(folderId);
  }

  async function startReviewItems(items, context) {
    if (!items || !items.length) {
      showToast("当前范围没有到期的知识点。", "info");
      return;
    }
    app.reviewContext = {
      source: context.source || "review",
      title: context.title || "复习",
      startedAt: Date.now()
    };
    app.activeMaterial = items[0].material;
    app.activeMaterialId = items[0].material.id;
    showView("engine");
    if (app.gameReady && BioApp.GameUI) BioApp.GameUI.beginSession();
    app.engine.start({
      material: items[0].material,
      mode: "review",
      reviewQueue: items,
      reviewContext: app.reviewContext,
      wrongBookMode: Boolean(context.wrongBookMode)
    });
  }

  async function startAllReview() {
    if (!SRS) return;
    const items = await SRS.reviewItemsForMaterials(app.materials);
    await startReviewItems(items, {
      source: "all-due",
      title: "今日全部复习",
      wrongBookMode: false
    });
  }

  async function startFolderReview(folderId) {
    if (!SRS) return;
    const folder = folderById(folderId);
    if (!folder) return;
    const folderIds = new Set(folderSubtreeIds(folderId));
    const materials = app.materials.filter((material) => folderIds.has(material.folderId));
    const items = await SRS.reviewItemsForMaterials(materials);
    if (!items.length) {
      showToast(`“${folder.name}”及其子文件夹当前没有到期知识点。`, "info");
      return;
    }
    await startReviewItems(items, {
      source: "folder-due",
      title: `复习文件夹：${folder.name}`,
      folderId,
      wrongBookMode: false
    });
  }

  async function startWrongReview(materialId) {
    if (!SRS) return;
    const items = app.wrongItems.filter((item) => !materialId || item.material.id === materialId);
    await startReviewItems(items, {
      source: "wrongbook",
      title: materialId ? "专项重练错题" : "全部错题专项重练",
      materialId: materialId || null,
      wrongBookMode: true
    });
  }

  function openMistakesView() {
    closeFloatingMenu();
    refreshReviewDashboard(false).then(() => {
      renderMistakesView();
      showView("mistakes");
    });
  }

  function renderMistakesView() {
    const groups = new Map();
    app.wrongItems.forEach((item) => {
      if (!groups.has(item.material.id)) groups.set(item.material.id, []);
      groups.get(item.material.id).push(item);
    });
    const totalLapses = app.wrongItems.reduce((sum, item) => sum + (Number(item.record.lapses) || 0), 0);
    const dueCount = app.wrongItems.filter((item) => SRS.isDue(item.record)).length;
    $("mistakesTotalCount").textContent = String(app.wrongItems.length);
    $("mistakesMaterialCount").textContent = String(groups.size);
    $("mistakesLapseCount").textContent = String(totalLapses);
    $("mistakesDueCount").textContent = String(dueCount);
    $("startWrongReviewTopBtn").disabled = !app.wrongItems.length;

    const container = $("mistakesGroups");
    container.replaceChildren();
    if (!app.wrongItems.length) {
      const empty = document.createElement("div");
      empty.className = "mistakes-empty";
      empty.textContent = "错题本是空的。继续保持。";
      container.appendChild(empty);
      return;
    }

    groups.forEach((items, materialId) => {
      const material = items[0].material;
      const group = document.createElement("section");
      group.className = "mistake-group";
      const header = document.createElement("div");
      header.className = "mistake-group-header";
      const heading = document.createElement("div");
      const title = document.createElement("h2");
      title.textContent = material.title;
      const summary = document.createElement("p");
      summary.textContent = `${items.length} 个薄弱知识点 · ${items.filter((item) => SRS.isDue(item.record)).length} 个今日到期`;
      heading.appendChild(title);
      heading.appendChild(summary);
      const start = document.createElement("button");
      start.type = "button";
      start.className = "button button-secondary compact";
      start.textContent = "专项重练此资料";
      start.addEventListener("click", () => startWrongReview(materialId));
      header.appendChild(heading);
      header.appendChild(start);
      group.appendChild(header);

      const list = document.createElement("div");
      list.className = "mistake-list";
      items.forEach((item) => {
        const details = document.createElement("details");
        details.className = "mistake-item";
        const summaryElement = document.createElement("summary");
        const name = document.createElement("span");
        name.className = "mistake-item-name";
        name.textContent = item.point.name;
        const meta = document.createElement("span");
        meta.className = "mistake-item-meta";
        meta.textContent = `失误 ${item.record.lapses || 0} 次 · ${item.record.dueDate || "未排期"}`;
        summaryElement.appendChild(name);
        summaryElement.appendChild(meta);
        details.appendChild(summaryElement);

        const body = document.createElement("div");
        body.className = "mistake-item-body";
        pointMemorySections(item.point).forEach((section) => {
          const copy = document.createElement("div");
          copy.className = "mistake-card-copy";
          const label = document.createElement("strong");
          label.textContent = section.label;
          const text = document.createElement("div");
          Renderer.renderInto(text, section.text || "（无内容）");
          copy.appendChild(label);
          copy.appendChild(text);
          body.appendChild(copy);
        });
        details.appendChild(body);
        list.appendChild(details);
      });
      group.appendChild(list);
      container.appendChild(group);
    });
  }

  async function createFolder(parentId) {
    const parent = parentId ? folderById(parentId) : null;
    const name = await askForText(
      parent ? `在“${parent.name}”中新建文件夹` : "新建文件夹",
      "输入一个容易识别的名称。",
      ""
    );
    if (!name || !name.trim()) return;
    const duplicate = folderChildren(parent ? parent.id : null)
      .some((folder) => normalizedTitle(folder.name) === normalizedTitle(name));
    if (duplicate) {
      showToast("同一级中已经有同名文件夹。", "error");
      return;
    }
    const folder = {
      id: Data.uid("folder"),
      name: name.trim(),
      parentId: parent ? parent.id : null,
      createdAt: new Date().toISOString()
    };
    await DB.put("folders", folder);
    if (parent) app.expandedFolders.add(parent.id);
    app.selectedFolderId = folder.id;
    persistFolderUiState();
    await loadLibrary();
    showToast(parent ? `已在“${parent.name}”中新建子文件夹。` : "文件夹已创建。", "success");
  }

  async function renameFolder(folder) {
    const name = await askForText("重命名文件夹", "输入新的文件夹名称。", folder.name);
    if (!name || !name.trim() || name.trim() === folder.name) return;
    const duplicate = folderChildren(folder.parentId)
      .some((item) => item.id !== folder.id && normalizedTitle(item.name) === normalizedTitle(name));
    if (duplicate) {
      showToast("同一级中已经有同名文件夹。", "error");
      return;
    }
    await DB.put("folders", { ...folder, name: name.trim() });
    await loadLibrary({ renderCourse: true });
    showToast("文件夹已重命名。", "success");
  }

  async function deleteFolder(folder) {
    const preview = await DB.getFolderDeletePreview(folder.id);
    const message = `确定删除文件夹“${folder.name}”吗？这将同时永久删除其下的 ${preview.childFolderCount} 个子文件夹、${preview.materials.length} 份学习资料及其全部遗忘曲线复习记录，无法恢复！`;
    const confirmed = await confirmAction("永久删除文件夹", message, "永久删除", true);
    if (!confirmed) return;
    const result = await DB.deleteFolderTree(folder.id);
    const activeDeleted = Boolean(
      app.activeMaterial && preview.materials.some((material) => material.id === app.activeMaterial.id)
    );
    if (activeDeleted && app.engine && app.engine.state) {
      app.engine.stop(false);
      showView("home");
    }
    if (app.activeMaterial && result.materials > 0) {
      if (activeDeleted) {
        app.activeMaterial = null;
        app.activeMaterialId = null;
      }
    }
    if (preview.folderIds.includes(app.selectedFolderId)) app.selectedFolderId = "all";
    preview.folderIds.forEach((id) => app.expandedFolders.delete(id));
    persistFolderUiState();
    await loadLibrary();
    if (!app.activeMaterial && app.activeView === "course") showView("home");
    showToast(`文件夹已永久删除：${result.childFolders} 个子文件夹、${result.materials} 份资料、${result.srs} 条复习记录。`, "success", 5200);
  }

  async function deleteMaterial(material) {
    const srsCount = await DB.countSrsForMaterial(material.id);
    const message = `确定永久删除资料“${material.title}”吗？其全部关卡内容、图片关联和 ${srsCount} 条遗忘曲线复习记录都会被删除，无法恢复！`;
    const confirmed = await confirmAction("永久删除资料", message, "永久删除", true);
    if (!confirmed) return;
    const result = await DB.deleteMaterialWithSrs(material.id);
    if (app.engine && app.engine.state && app.engine.state.material
      && app.engine.state.material.id === material.id) {
      app.engine.stop(false);
      showView("home");
    }
    if (app.activeMaterialId === material.id) {
      app.activeMaterialId = null;
      app.activeMaterial = null;
    }
    await loadLibrary();
    if (app.activeView === "course" && !app.activeMaterial) showView("home");
    showToast(`已删除资料及 ${result.srs} 条复习记录。`, "success");
  }

  function openFolderPicker(material) {
    app.moveMaterialId = material.id;
    app.moveTargetFolderId = material.folderId || "__root__";
    $("folderPickerIntro").textContent = `为“${material.title}”选择目标位置。当前位于：${folderPath(material.folderId)}`;
    renderFolderPicker();
    showModal("folderPickerModal");
  }

  function renderFolderPicker() {
    const picker = $("folderPickerTree");
    picker.replaceChildren();
    const selected = app.moveTargetFolderId || "__root__";

    const addRow = (id, labelText, depth) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = `folder-picker-row${selected === id ? " is-selected" : ""}`;
      row.style.setProperty("--tree-depth", String(depth));
      const icon = document.createElement("span");
      icon.className = "folder-icon";
      icon.textContent = id === "__root__" ? "⌂" : "□";
      const label = document.createElement("span");
      label.textContent = labelText;
      row.appendChild(icon);
      row.appendChild(label);
      row.addEventListener("click", () => {
        app.moveTargetFolderId = id;
        renderFolderPicker();
      });
      picker.appendChild(row);
    };

    addRow("__root__", "根目录", 0);
    const seen = new Set();
    const addChildren = (parentId, depth) => {
      folderChildren(parentId)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
        .forEach((folder) => {
          if (seen.has(folder.id)) return;
          seen.add(folder.id);
          addRow(folder.id, folder.name, depth);
          addChildren(folder.id, depth + 1);
        });
    };
    addChildren(null, 1);
    const folderIds = new Set(app.folders.map((folder) => folder.id));
    app.folders
      .filter((folder) => folder.parentId && !folderIds.has(folder.parentId))
      .forEach((folder) => addRow(folder.id, folder.name, 1));
  }

  async function confirmMoveMaterial() {
    if (!app.moveMaterialId) return;
    const folderId = app.moveTargetFolderId === "__root__" ? null : app.moveTargetFolderId;
    const material = await DB.moveMaterial(app.moveMaterialId, folderId);
    if (app.activeMaterial && app.activeMaterial.id === material.id) app.activeMaterial = material;
    if (folderId) app.expandedFolders.add(folderId);
    persistFolderUiState();
    hideModal("folderPickerModal");
    await loadLibrary({ renderCourse: true });
    showToast(`资料已移动到“${folderPath(folderId)}”。`, "success");
  }

  function pointMemorySections(point) {
    if (point && point.card) {
      return [
        { label: "正面钩子", text: point.card.front || "" },
        { label: "核心记忆", text: point.card.back || "", secondary: true }
      ];
    }
    const teachingText = (point && point.lesson_steps || [])
      .filter((step) => step && step.kind === "teach")
      .map((step) => step.text || "")
      .filter(Boolean)
      .join("\n\n");
    return [{ label: "分步讲解", text: teachingText || "（未提供讲解）" }];
  }

  function buildMemoryMarkdown(material) {
    const lines = [`# ${material.title} · 必背清单`, ""];
    (material.data.levels || []).forEach((level, levelIndex) => {
      lines.push(`## 第 ${levelIndex + 1} 关 · ${level.title}`);
      lines.push("");
      (level.points || []).forEach((point, pointIndex) => {
        lines.push(`### ${pointIndex + 1}. ${point.name}`);
        lines.push("");
        pointMemorySections(point).forEach((section) => {
          lines.push(`**${section.label}**`);
          lines.push("");
          lines.push(section.text);
          lines.push("");
        });
      });
    });
    return lines.join("\n").trim();
  }

  function openMemoryList(material) {
    app.memoryRaw = buildMemoryMarkdown(material);
    $("memoryModalTitle").textContent = `${material.title} · 必背清单`;
    $("memoryModalIntro").textContent = `共 ${materialStats(material).points} 个知识点。清单来自每张知识卡或分步讲解。`;
    const list = $("memoryList");
    list.replaceChildren();
    (material.data.levels || []).forEach((level, levelIndex) => {
      const group = document.createElement("section");
      group.className = "memory-level";
      const heading = document.createElement("h3");
      heading.textContent = `第 ${levelIndex + 1} 关 · ${level.title}`;
      group.appendChild(heading);
      (level.points || []).forEach((point) => {
        const entry = document.createElement("article");
        entry.className = "memory-entry";
        const title = document.createElement("h4");
        title.textContent = point.name;
        entry.appendChild(title);
        pointMemorySections(point).forEach((section) => {
          const content = document.createElement("div");
          if (section.secondary) content.className = "memory-back";
          Renderer.renderInto(content, section.text || "（无内容）");
          entry.appendChild(content);
        });
        group.appendChild(entry);
      });
      list.appendChild(group);
    });
    showModal("memoryModal");
  }

  function populateImportFolderSelect(defaultFolderId) {
    const select = $("importFolderSelect");
    select.replaceChildren();
    const root = document.createElement("option");
    root.value = "__root__";
    root.textContent = "根目录";
    select.appendChild(root);
    const seen = new Set();
    const append = (parentId, depth) => {
      folderChildren(parentId)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
        .forEach((folder) => {
          if (seen.has(folder.id)) return;
          seen.add(folder.id);
          const option = document.createElement("option");
          option.value = folder.id;
          option.textContent = `${"— ".repeat(depth)}${folder.name}`;
          select.appendChild(option);
          append(folder.id, depth + 1);
        });
    };
    append(null, 0);
    const folderIds = new Set(app.folders.map((folder) => folder.id));
    app.folders
      .filter((folder) => folder.parentId && !folderIds.has(folder.parentId))
      .forEach((folder) => {
        const option = document.createElement("option");
        option.value = folder.id;
        option.textContent = folder.name;
        select.appendChild(option);
      });
    select.value = defaultFolderId && defaultFolderId !== "all" && folderIds.has(defaultFolderId)
      ? defaultFolderId
      : "__root__";
  }

  function setSidebarCollapsed(collapsed) {
    app.sidebarCollapsed = Boolean(collapsed);
    document.body.classList.toggle("sidebar-collapsed", app.sidebarCollapsed);
    const toggle = $("sidebarCollapseBtn");
    toggle.textContent = app.sidebarCollapsed ? "›" : "‹";
    toggle.setAttribute("aria-expanded", String(!app.sidebarCollapsed));
    toggle.setAttribute("aria-label", app.sidebarCollapsed ? "展开资料库" : "折叠资料库");
    DB.setSetting("sidebarCollapsed", app.sidebarCollapsed).catch(() => {});
  }

  function renderHome() {
    $("librarySummary").textContent = upToDateSummary();
    const recent = $("recentMaterial");
    recent.replaceChildren();
    if (!app.materials.length) {
      const text = document.createElement("p");
      text.textContent = "还没有学习资料。";
      const importButton = document.createElement("button");
      importButton.type = "button";
      importButton.className = "text-button";
      importButton.textContent = "导入 JSON →";
      importButton.addEventListener("click", () => openImport("learn"));
      recent.appendChild(text);
      recent.appendChild(importButton);
      recent.className = "recent-empty";
      return;
    }
    recent.className = "";
    app.materials.slice(0, 3).forEach((material) => {
      const stats = materialStats(material);
      const item = document.createElement("div");
      item.className = "recent-course";
      item.tabIndex = 0;
      item.setAttribute("role", "button");
      const mark = document.createElement("span");
      mark.className = "recent-course-mark";
      mark.textContent = "↗";
      const content = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = material.title;
      const detail = document.createElement("small");
      detail.textContent = `${stats.levels} 关 · ${stats.points} 个知识点 · 已通过 ${stats.percent}%`;
      content.appendChild(title);
      content.appendChild(detail);
      item.appendChild(mark);
      item.appendChild(content);
      const open = () => openMaterial(material.id);
      item.addEventListener("click", open);
      item.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") open();
      });
      recent.appendChild(item);
    });
  }

  function upToDateSummary() {
    const pointCount = app.materials.reduce((sum, material) => sum + materialStats(material).points, 0);
    return `${app.materials.length} 份资料 · ${pointCount} 个知识点`;
  }

  async function openMaterial(materialId, options) {
    const material = app.materials.find((item) => item.id === materialId) || await DB.get("materials", materialId);
    if (!material) {
      showToast("找不到这份资料。", "error");
      return;
    }
    app.activeMaterialId = material.id;
    app.activeMaterial = material;
    if (!options || options.markOpened !== false) {
      material.progress = material.progress || Data.newProgress();
      material.progress.lastOpenedAt = new Date().toISOString();
      await DB.saveMaterial(material);
    }
    renderSidebarMaterials();
    renderCourse(material);
    showView("course");
  }

  function renderCourse(material) {
    const data = material.data || {};
    const stats = materialStats(material);
    const passed = new Set(material.progress && material.progress.passed || []);
    $("courseTitle").textContent = data.title || material.title || "未命名资料";
    $("courseGoal").textContent = (data.levels || []).map((level) => level.goal).filter(Boolean).join(" · ");
    $("coursePartText").textContent = `${materialPartLabel(material)} · ${folderPath(material.folderId)} · 默认${materialMode(material) === "review" ? "复习" : "新学"}模式`;
    $("courseLevelCount").textContent = String(stats.levels);
    $("coursePointCount").textContent = String(stats.points);
    $("courseQuestionCount").textContent = String(stats.questions);
    $("courseProgressCount").textContent = `${stats.percent}%`;
    $("courseStartLearnBtn").textContent = stats.firstUnpassedPointId
      ? "新学模式 · 继续"
      : (stats.levels ? "新学模式 · 重学" : "新学模式");
    $("courseStartLearnBtn").disabled = !stats.levels;
    $("courseStartReviewBtn").textContent = materialMode(material) === "review"
      ? "复习模式 · 默认"
      : "复习模式";

    const map = $("courseMap");
    map.replaceChildren();
    (data.levels || []).forEach((level, levelIndex) => {
      const levelPassed = (level.points || []).filter((point) => passed.has(point.id)).length;
      const levelPercent = level.points.length ? Math.round((levelPassed / level.points.length) * 100) : 0;
      const card = document.createElement("article");
      card.className = "level-card";
      const header = document.createElement("div");
      header.className = "course-map-header";
      const heading = document.createElement("div");
      heading.className = "level-heading";
      const index = document.createElement("span");
      index.className = "level-index";
      index.textContent = String(levelIndex + 1).padStart(2, "0");
      const titleGroup = document.createElement("div");
      titleGroup.className = "level-title-group";
      const title = document.createElement("h2");
      title.textContent = level.title || `第 ${levelIndex + 1} 关`;
      const type = document.createElement("span");
      type.className = "pill accent";
      type.textContent = level.type || "知识点";
      const goal = document.createElement("p");
      goal.textContent = level.goal || level.type || "";
      titleGroup.appendChild(title);
      titleGroup.appendChild(goal);
      heading.appendChild(index);
      heading.appendChild(titleGroup);
      const progress = document.createElement("div");
      progress.className = "level-progress";
      const progressText = document.createElement("strong");
      progressText.textContent = `${levelPassed} / ${level.points.length}`;
      const track = document.createElement("div");
      track.className = "level-progress-track";
      const fill = document.createElement("i");
      fill.style.width = `${levelPercent}%`;
      track.appendChild(fill);
      progress.appendChild(progressText);
      progress.appendChild(track);
      const levelState = levelPassed === level.points.length && level.points.length
        ? { text: "已完成", className: "complete" }
        : (levelPassed > 0
          ? { text: "进行中", className: "progress" }
          : { text: "未开始", className: "" });
      const status = document.createElement("span");
      status.className = `level-status ${levelState.className}`.trim();
      status.textContent = levelState.text;
      const headerActions = document.createElement("div");
      headerActions.className = "level-header-actions";
      headerActions.appendChild(type);
      headerActions.appendChild(status);
      headerActions.appendChild(progress);
      header.appendChild(heading);
      header.appendChild(headerActions);
      card.appendChild(header);

      const pointGrid = document.createElement("div");
      pointGrid.className = "point-grid";
      (level.points || []).forEach((point) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `point-chip${passed.has(point.id) ? " is-passed" : ""}`;
        chip.dataset.pointId = point.id;
        const state = document.createElement("span");
        state.className = "point-state";
        const name = document.createElement("span");
        name.textContent = point.name;
        const statusText = document.createElement("span");
        statusText.className = "point-status";
        statusText.textContent = passed.has(point.id) ? "已掌握" : "待学习";
        chip.appendChild(state);
        chip.appendChild(name);
        chip.appendChild(statusText);
        chip.addEventListener("click", () => startEngine(material, "learn", point.id, false));
        pointGrid.appendChild(chip);
      });
      card.appendChild(pointGrid);
      map.appendChild(card);
    });

    const finalQuestions = data.final || [];
    $("finalSection").classList.toggle("is-hidden", !finalQuestions.length);
    $("startFinalBtn").disabled = !finalQuestions.length;
  }

  async function startEngine(material, mode, startPointId, finalOnly) {
    if (!material) return;
    app.reviewContext = null;
    app.activeMaterialId = material.id;
    app.activeMaterial = material;
    showView("engine");
    if (app.gameReady && BioApp.GameUI) BioApp.GameUI.beginSession();
    try {
      app.engine.start({
        material,
        mode,
        startPointId: startPointId || null,
        finalOnly: Boolean(finalOnly),
        includeFinal: true
      });
    } catch (error) {
      console.error(error);
      showToast(`无法开始答题：${error.message}`, "error", 6000);
      showView("course");
    }
  }

  async function restartLearning(material) {
    if (!material || app.restartPending) return;
    app.restartPending = true;
    const learnButton = $("courseStartLearnBtn");
    const previousProgress = material.progress;
    const previousUpdatedAt = material.updatedAt;
    clearTimeout(app.progressSaveTimer);
    material.progress = BioApp.Data.newProgress();
    material.progress.lastOpenedAt = new Date().toISOString();
    if (learnButton) learnButton.disabled = true;
    try {
      await DB.saveMaterial(material);
      await startEngine(material, "learn", null, false);
    } catch (error) {
      material.progress = previousProgress;
      material.updatedAt = previousUpdatedAt;
      console.error(error);
      showToast("重置学习进度失败，请检查浏览器存储权限。", "error", 6000);
    } finally {
      app.restartPending = false;
      if (learnButton) learnButton.disabled = !materialStats(material).levels;
    }
  }

  function returnToCourse(material) {
    const reviewContext = app.reviewContext;
    if (reviewContext) {
      if (app.engine && app.engine.state) app.engine.stop(false);
      app.reviewContext = null;
      refreshReviewDashboard(false).then(() => {
        if (reviewContext.source === "wrongbook") {
          renderMistakesView();
          showView("mistakes");
        } else {
          showView("home");
        }
      });
      loadLibrary();
      return;
    }
    if (material) {
      app.activeMaterial = material;
      app.activeMaterialId = material.id;
    }
    if (app.engine && app.engine.state) app.engine.stop(false);
    if (app.activeMaterial) {
      renderCourse(app.activeMaterial);
      renderSidebarMaterials();
      showView("course");
    } else {
      showView("home");
    }
    loadLibrary();
  }

  async function exitEngine() {
    if (!app.engine || !app.engine.state) {
      returnToCourse(app.activeMaterial);
      return;
    }
    if (app.engine.state.phase !== "summary") {
      const leave = await confirmAction("退出本次答题？", "当前会话内的回炉队列会保留到下次进入，但本次尚未完成的题目不会计为通过。", "退出答题");
      if (!leave) return;
    }
    returnToCourse(app.activeMaterial);
  }

  function openImport(mode) {
    app.importMode = mode === "review" ? "review" : "learn";
    $("jsonTextArea").value = "";
    $("jsonFileInput").value = "";
    $("importFeedback").className = "inline-feedback is-hidden";
    $("importFeedback").textContent = "";
    document.querySelectorAll("[data-import-mode]").forEach((buttonElement) => {
      buttonElement.classList.toggle("is-active", buttonElement.dataset.importMode === app.importMode);
    });
    populateImportFolderSelect(app.selectedFolderId);
    $("importModalTitle").textContent = app.importMode === "review" ? "复习导入" : "新学导入";
    showModal("importModal");
  }

  async function readJsonFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      $("jsonTextArea").value = text;
      $("importFeedback").className = "inline-feedback success";
      $("importFeedback").textContent = `已读取 ${file.name}，点击「校验并导入」继续。`;
    } catch (error) {
      $("importFeedback").className = "inline-feedback error";
      $("importFeedback").textContent = `读取文件失败：${error.message}`;
    }
  }

  async function confirmImport() {
    const text = $("jsonTextArea").value.trim();
    if (!text) {
      $("importFeedback").className = "inline-feedback error";
      $("importFeedback").textContent = "请选择 JSON 文件或粘贴资料内容。";
      return;
    }
    const importButton = $("confirmImportBtn");
    importButton.disabled = true;
    importButton.textContent = "正在校验…";
    $("importFeedback").className = "inline-feedback info";
    $("importFeedback").textContent = "正在解析、校验并合并分段资料…";
    try {
      const parsed = Data.parseJsonDocument(text);
      let candidate = Data.validateData(parsed);
      let existing = await DB.get("materials", candidate.id);
      if (!existing) {
        existing = app.materials.find((material) =>
          material.data && material.data.format === candidate.format &&
          normalizedTitle(material.title || material.data.title) === normalizedTitle(candidate.title)
        ) || null;
      }

      if (existing) {
        if (existing.data && existing.data.format !== candidate.format) {
          throw new Error(
            `同名资料“${existing.title || candidate.title}”使用 ${existing.data.format} 格式。` +
            `为保护已有进度，v1 与 v2 不能互相覆盖；请修改新资料的 id 或标题后再导入。`
          );
        }
        const importedParts = Data.getImportedParts(existing);
        const isNewPart = !importedParts.includes(candidate.part);
        if (!isNewPart || existing.id !== candidate.id) {
          const confirmed = await confirmAction(
            "资料已存在",
            `检测到资料“${existing.title || candidate.title}”已存在，是否覆盖更新内容？（相同知识点 ID 的遗忘曲线复习记录将被保留）`,
            "覆盖更新",
            true
          );
          if (!confirmed) {
            $("importFeedback").className = "inline-feedback info";
            $("importFeedback").textContent = "已取消覆盖，本次内容没有写入。";
            return;
          }
          candidate.id = existing.id;
        }
      }

      const folderValue = $("importFolderSelect").value;
      const targetFolderId = folderValue === "__root__" ? null : folderValue;
      const result = await Data.importData(candidate, app.importMode);
      result.material.folderId = targetFolderId;
      result.material.mode = app.importMode;
      result.material.studyMode = app.importMode;
      result.material.data.mode = app.importMode;
      await DB.saveMaterial(result.material);
      if (targetFolderId) app.expandedFolders.add(targetFolderId);
      persistFolderUiState();
      $("importFeedback").className = "inline-feedback success";
      $("importFeedback").textContent = result.merged
        ? "分段合并成功。关卡与知识点已去重更新。"
        : "导入成功。资料已保存到本机。";
      app.activeMaterialId = result.material.id;
      app.activeMaterial = result.material;
      hideModal("importModal");
      await loadLibrary();
      await openMaterial(result.material.id, { markOpened: false });
      showToast(result.merged ? "资料已合并并更新。" : "资料导入成功。", "success");
    } catch (error) {
      console.error(error);
      $("importFeedback").className = "inline-feedback error";
      $("importFeedback").textContent = error.message || "导入失败。";
    } finally {
      importButton.disabled = false;
      importButton.textContent = "校验并导入";
    }
  }

  async function refreshMissingBadge(renderCards) {
    try {
      const stored = await DB.getAll("images");
      const available = new Set(stored.map((row) => row.file));
      let count = 0;
      const counts = new Map();
      app.materials.forEach((material) => {
        const declared = BioApp.Images.references(material);
        const missing = declared.filter((image) => !available.has(image.file)).length;
        counts.set(material.id, missing);
        count += missing;
      });
      app.missingImageCounts = counts;
      $("missingImageBadge").textContent = String(count);
      if (renderCards !== false) renderSidebarMaterials();
    } catch (error) {
      console.warn("缺图统计失败", error);
    }
  }

  async function refreshReviewDashboard(renderCards) {
    if (!SRS) return;
    try {
      const [counts, wrongItems] = await Promise.all([
        SRS.dueCountByMaterial(app.materials),
        SRS.wrongItems(app.materials)
      ]);
      app.dueCounts = counts;
      app.wrongItems = wrongItems;
      const dueTotal = Array.from(counts.values()).reduce((sum, count) => sum + count, 0);
      $("todayDueTopCount").textContent = String(dueTotal);
      $("todayDueSideCount").textContent = String(dueTotal);
      $("wrongBookCount").textContent = String(wrongItems.length);
      if (renderCards !== false) {
        renderSidebarMaterials();
        if (app.activeView === "mistakes") renderMistakesView();
      }
    } catch (error) {
      console.warn("复习统计读取失败", error);
    }
  }

  async function resolveImageMaterial(preferredId) {
    if (preferredId) {
      return app.materials.find((material) => material.id === preferredId) || null;
    }
    if (app.activeMaterialId) {
      const active = app.materials.find((material) => material.id === app.activeMaterialId);
      if (active) return active;
    }
    const stored = await DB.getAll("images");
    const available = new Set(stored.map((row) => row.file));
    return app.materials.find((material) => BioApp.Images.references(material)
      .some((image) => !available.has(image.file))) || app.materials[0] || null;
  }

  async function openMissingImages(preferredId) {
    const material = await resolveImageMaterial(preferredId);
    if (!material) {
      showToast("还没有可检查的资料。", "info");
      return;
    }
    app.activeMaterialId = material.id;
    app.activeMaterial = material;
    const status = await BioApp.Images.status(material);
    $("imagesModalIntro").textContent = `正在检查《${material.title}》引用的 ${status.declared.length} 张图片。缺少的图片不会阻断答题。`;
    const list = $("missingImagesList");
    list.replaceChildren();
    if (!status.missing.length) {
      const empty = document.createElement("div");
      empty.className = "inline-feedback success";
      empty.textContent = "这份资料引用的图片已经齐全。";
      list.appendChild(empty);
    } else {
      status.missing.forEach((image) => {
        const row = document.createElement("div");
        row.className = "missing-image-row";
        const content = document.createElement("div");
        const file = document.createElement("span");
        file.className = "missing-image-file";
        file.textContent = image.file;
        const desc = document.createElement("small");
        desc.textContent = image.desc || "没有图片说明";
        content.appendChild(file);
        content.appendChild(desc);
        const state = document.createElement("span");
        state.className = "pill warn";
        state.textContent = "待上传";
        row.appendChild(content);
        row.appendChild(state);
        list.appendChild(row);
      });
    }
    $("imageUploadHint").textContent = status.missing.length
      ? "选择图片后，系统只保存文件名与资料清单匹配的图片。"
      : "若需替换现有图片，也可继续上传。";
    showModal("imagesModal");
  }

  async function uploadMissingImages(files) {
    const material = await resolveImageMaterial();
    if (!material || !files || !files.length) return;
    const uploadButton = $("uploadImagesBtn");
    uploadButton.disabled = true;
    uploadButton.textContent = "正在保存…";
    try {
      const result = await BioApp.Images.upload(files, material);
      let message = `已保存 ${result.saved.length} 张图片。`;
      if (result.unmatched.length) message += ` ${result.unmatched.length} 个文件名不在清单中。`;
      if (result.skipped.length) message += ` ${result.skipped.length} 个文件不是图片。`;
      showToast(message, result.saved.length ? "success" : "info", 5500);
      await refreshMissingBadge();
      await openMissingImages(material.id);
    } catch (error) {
      console.error(error);
      showToast(`图片上传失败：${error.message}`, "error", 6000);
    } finally {
      uploadButton.disabled = false;
      uploadButton.textContent = "选择图片上传";
      $("imagesFileInput").value = "";
    }
  }

  function applyTheme(theme) {
    const next = theme === "day" ? "day" : "night";
    document.documentElement.dataset.theme = next;
    const icon = next === "day" ? "☀" : "☾";
    $("themeToggleBtn").textContent = icon;
    $("engineThemeBtn").textContent = icon;
    document.querySelectorAll("[data-theme-choice]").forEach((element) => {
      element.classList.toggle("is-active", element.dataset.themeChoice === next);
    });
    DB.setSetting("theme", next).catch(() => {});
  }

  function toggleTheme() {
    applyTheme(document.documentElement.dataset.theme === "day" ? "night" : "day");
  }

  function applyFontSize(size) {
    const numeric = Number(size) || 16;
    const normalized = ALLOWED_FONT_SIZES.reduce((closest, option) =>
      Math.abs(option - numeric) < Math.abs(closest - numeric) ? option : closest
    , 16);
    document.documentElement.style.setProperty("--reading-size", `${normalized}px`);
    if ($("fontSizeValue")) $("fontSizeValue").textContent = String(normalized);
    document.querySelectorAll("[data-font-size-choice]").forEach((element) => {
      element.classList.toggle("is-active", Number(element.dataset.fontSizeChoice) === normalized);
    });
    DB.setSetting("fontSize", normalized).catch(() => {});
  }

  function applySpeechAutoRead(enabled) {
    const normalized = Boolean(enabled);
    app.speechAutoRead = normalized;
    Speech.setAutoRead(normalized);
    const toggle = $("speechAutoReadToggle");
    if (toggle) toggle.checked = normalized;
    DB.setSetting("speechAutoRead", normalized).catch(() => {});
  }

  function scheduleProgressSave(material, immediate) {
    clearTimeout(app.progressSaveTimer);
    const save = () => {
      DB.saveMaterial(material).catch((error) => {
        console.error(error);
        showToast("学习进度保存失败，请检查浏览器存储权限。", "error", 6000);
      });
    };
    if (immediate) {
      save();
      return;
    }
    app.progressSaveTimer = window.setTimeout(save, 180);
  }

  function setupEngine() {
    app.engine = new BioApp.Engine({
      mount: $("engineMount"),
      statusBar: $("engineStatus"),
      progressLabel: $("engineProgressLabel"),
      notify: showToast,
      onProgress: scheduleProgressSave,
      onSrsChange: () => refreshReviewDashboard(),
      onExit: () => returnToCourse(app.activeMaterial),
      onFinished: (material) => returnToCourse(material),
      onAnswerResult: (event) => {
        if (!app.gameReady || !BioApp.Game) return null;
        try {
          const result = BioApp.Game.recordAnswer(event);
          return result ? result.reward : null;
        } catch (error) {
          console.warn("养成奖励结算失败，学习流程不受影响。", error);
          return null;
        }
      },
      onPointRead: (event) => {
        if (!app.gameReady || !BioApp.Game) return;
        try {
          BioApp.Game.recordRead(event);
        } catch (error) {
          console.warn("养成阅读记录失败，学习流程不受影响。", error);
        }
      }
    });
  }

  function setupGame() {
    if (!BioApp.Game || !BioApp.GameUI) {
      console.warn("养成模块文件缺失，已禁用养成功能。");
      app.gameReady = false;
      if (BioApp.GameUI && typeof BioApp.GameUI.setUnavailable === "function") {
        BioApp.GameUI.setUnavailable();
      }
      return;
    }
    try {
      const result = BioApp.Game.init();
      if (!result || !result.ready) throw new Error("养成存档初始化失败。");
      BioApp.GameUI.init({
        navigate: (destination) => {
          if (["pet", "room", "shop", "bag"].includes(destination)) showView(destination);
        },
        notify: showToast
      });
      app.gameReady = true;
    } catch (error) {
      console.warn("养成模块初始化失败，已禁用养成功能；学习功能继续运行。", error);
      app.gameReady = false;
      try {
        if (typeof BioApp.GameUI.setUnavailable === "function") BioApp.GameUI.setUnavailable();
      } catch (uiError) {
        console.warn("养成界面禁用失败。", uiError);
      }
    }
  }

  function demoData() {
    return {
      format: "bio-quest-v1",
      id: "bioquest-demo-10-types",
      title: "十题型 · 细胞膜与物质运输",
      part: 1,
      total_parts: 1,
      levels: [
        {
          id: "demo-level-transport",
          title: "细胞膜与运输",
          type: "基础理解",
          goal: "用扩散、渗透和主动运输解释细胞如何交换物质。",
          points: [
            {
              id: "demo-choice",
              name: "主动运输的能量依赖",
              card: {
                front: "细胞逆浓度梯度吸收离子时，为什么需要能量？",
                back: "逆浓度梯度运输不能只依靠扩散。载体蛋白改变构象时，需要 ATP 水解提供能量。",
                image: ""
              },
              hint: "看运输方向是否与浓度梯度一致。",
              alt_explanation: "可以把主动运输想成“上坡推车”：方向反着来，所以需要额外能量。",
              questions: [
                {
                  kind: "choice",
                  role: "learn",
                  stem: "下列哪一项最能说明根细胞吸收 $\\ce{K+}$ 属于主动运输？",
                  options: [
                    "K⁺ 可自由穿过磷脂双分子层",
                    "运输需要载体并消耗能量，可逆浓度梯度进行",
                    "只在细胞死亡后发生",
                    "运输速度与浓度差始终无关"
                  ],
                  answer: 1,
                  option_notes: [
                    "K⁺ 带电，不能自由通过膜的疏水核心。",
                    "关键特征是载体、能量和逆浓度梯度。",
                    "活细胞才维持选择透过性。",
                    "浓度差会影响许多运输过程。"
                  ],
                  explain: "主动运输需要载体蛋白和能量，可逆浓度梯度运输。",
                  related: ["demo-classify"]
                },
                {
                  kind: "judge",
                  role: "remedy",
                  stem: "主动运输可以逆浓度梯度进行。",
                  answer: true,
                  explain: "正确。主动运输正是能逆浓度梯度积累物质。",
                  related: []
                }
              ]
            },
            {
              id: "demo-judge",
              name: "水的渗透方向",
              card: {
                front: "水会从哪一侧流向哪一侧？",
                back: "水分子从水势较高的区域向水势较低的区域净移动。低渗溶液中，细胞外水势通常更高。",
                image: ""
              },
              hint: "比较两侧溶液浓度，而不是比较“水的多少”。",
              alt_explanation: "溶质越多，水势通常越低。水会向“溶质更拥挤”的一侧移动。",
              questions: [
                {
                  kind: "judge",
                  role: "learn",
                  stem: "红细胞放入低渗溶液时，水分子净进入细胞。",
                  answer: true,
                  explain: "低渗溶液中细胞外水势较高，水净进入红细胞。",
                  related: ["demo-concentration"]
                }
              ]
            },
            {
              id: "demo-match",
              name: "三种运输方式",
              card: {
                front: "简单扩散、协助扩散、主动运输怎样区分？",
                back: "分别看是否需要膜蛋白、是否耗能。三种方式都可能顺浓度梯度，但主动运输通常逆浓度梯度并耗能。",
                image: ""
              },
              hint: "先问是否用蛋白，再问是否花能量。",
              alt_explanation: "把运输方式分成两问：有没有“门”，有没有“油费”。",
              questions: [
                {
                  kind: "match",
                  role: "learn",
                  stem: "把运输方式与典型例子配对。",
                  pairs: [
                    ["简单扩散", "O₂ 通过细胞膜"],
                    ["协助扩散", "葡萄糖通过载体蛋白"],
                    ["主动运输", "Na⁺/K⁺ 泵"]
                  ],
                  explain: "简单扩散不需蛋白；协助扩散需蛋白但不耗能；主动运输两者都需。",
                  related: ["demo-classify"]
                }
              ]
            },
            {
              id: "demo-classify",
              name: "运输方式归类",
              card: {
                front: "看到实例时，怎样快速归类？",
                back: "先判断是否需要载体，再判断是否消耗细胞代谢能量。",
                image: ""
              },
              hint: "高能消耗通常是主动运输的提示。",
              alt_explanation: "把每个实例想成一张运输车票：普通门票、专用通道、收费通道。",
              questions: [
                {
                  kind: "classify",
                  role: "learn",
                  stem: "将这些运输实例归入两类。",
                  buckets: ["被动运输", "主动运输"],
                  items: [
                    { text: "O₂ 进入肺泡细胞", bucket: "被动运输" },
                    { text: "红细胞吸收葡萄糖", bucket: "被动运输" },
                    { text: "根细胞逆浓度吸收 K⁺", bucket: "主动运输" },
                    { text: "小肠上皮细胞吸收氨基酸并耗能", bucket: "主动运输" }
                  ],
                  image: "demo-cell-transport.png",
                  explain: "判断关键是载体与能量，以及是否逆浓度梯度。",
                  related: ["demo-choice"]
                }
              ]
            },
            {
              id: "demo-order",
              name: "渗透实验的推理顺序",
              card: {
                front: "预测红细胞形态变化，应按什么顺序推理？",
                back: "先比较溶液与细胞质浓度，再判断水势差，随后判断水净移动方向，最后预测形态。",
                image: ""
              },
              hint: "从环境条件开始，最后才得出细胞形态。",
              alt_explanation: "顺序像多米诺：浓度差推动水，水推动体积，体积改变形态。",
              questions: [
                {
                  kind: "order",
                  role: "learn",
                  stem: "把预测红细胞形态变化的步骤排成合理顺序。",
                  steps: [
                    "比较细胞外溶液与细胞内液的浓度",
                    "判断细胞内外的水势差",
                    "确定水的净移动方向",
                    "判断红细胞体积与形态变化"
                  ],
                  explain: "推理链应从浓度条件逐步走到水的移动和形态结果。",
                  related: ["demo-judge"]
                }
              ]
            },
            {
              id: "demo-concentration",
              name: "水势填空",
              card: {
                front: "水势高低决定什么？",
                back: "水分子从水势高处向水势低处净移动。水势不是“水的数量”的同义词。",
                image: ""
              },
              hint: "先看溶质浓度，再判断水势。",
              alt_explanation: "溶质越多，通常水势越低；水会向水势低的一侧聚集。",
              questions: [
                {
                  kind: "fill",
                  role: "learn",
                  stem: "水分子净移动的方向是：从水势 {{1}} 的区域向水势 {{2}} 的区域移动。",
                  blanks: [
                    { answer: "较高", options: ["较高", "较低"] },
                    { answer: "较低", options: ["较高", "较低"] }
                  ],
                  explain: "水势高处的自由水更多，净移动朝向水势低处。",
                  related: ["demo-order"]
                }
              ]
            },
            {
              id: "demo-table",
              name: "低渗溶液下的结果预测",
              card: {
                front: "细胞外液变稀，红细胞会怎样？",
                back: "溶液低渗时，细胞外水势高，水净进入细胞，红细胞可膨胀甚至破裂。",
                image: ""
              },
              hint: "“低渗”描述的是细胞外溶液相对细胞质而言。",
              alt_explanation: "想象海绵放进更稀的水里，水会往更“浓”的细胞内部跑。",
              questions: [
                {
                  kind: "table",
                  role: "learn",
                  stem: "补全不同溶液条件下红细胞的变化。",
                  headers: ["溶液条件", "主要水移动", "红细胞形态"],
                  rows: [
                    ["低渗", {
                      answer: "净进入细胞",
                      options: ["净进入细胞", "净离开细胞", "无明显净移动"]
                    }, {
                      answer: "膨胀或破裂",
                      options: ["膨胀或破裂", "皱缩", "维持原状"]
                    }],
                    ["高渗", {
                      answer: "净离开细胞",
                      options: ["净进入细胞", "净离开细胞", "无明显净移动"]
                    }, {
                      answer: "皱缩",
                      options: ["膨胀或破裂", "皱缩", "维持原状"]
                    }]
                  ],
                  explain: "低渗吸水，高渗失水；等渗时净移动接近零。",
                  related: ["demo-judge", "demo-concentration"]
                }
              ]
            },
            {
              id: "demo-steps",
              name: "根据变化推断运输方式",
              card: {
                front: "加入呼吸抑制剂后吸收变慢，能说明什么？",
                back: "若某物质吸收对能量供应敏感，又有饱和现象，支持主动运输。",
                image: ""
              },
              hint: "抑制剂影响能量，载体数量影响饱和速度。",
              alt_explanation: "分别检查“是否费力”和“是否需要特定通道”。",
              questions: [
                {
                  kind: "steps",
                  role: "learn",
                  stem: "综合分析呼吸抑制剂与离子浓度对运输的影响，完成下面的推理链。",
                  scaffold: 2,
                  steps: [
                    {
                      prompt: "实验发现：缺氧时某离子吸收明显下降。第一步应推断什么？",
                      options: ["运输可能依赖细胞供能", "运输一定不需要载体", "细胞膜已经完全消失"],
                      answer: 0,
                      explain: "对供能敏感，说明运输过程可能消耗 ATP。"
                    },
                    {
                      prompt: "再加入足量离子后，吸收速率最终不再上升。这更支持什么？",
                      options: ["载体数量可能有限", "离子会自行分解", "水势差不再存在"],
                      answer: 0,
                      explain: "饱和现象通常提示载体数量有限。"
                    },
                    {
                      prompt: "综合两项证据，最合理的运输方式是？",
                      options: ["自由扩散", "协助扩散", "主动运输"],
                      answer: 2,
                      explain: "需要能量且出现载体饱和，符合主动运输特征。"
                    }
                  ],
                  explain: "供能敏感加载体饱和，支持主动运输。",
                  related: ["demo-match"]
                }
              ]
            },
            {
              id: "demo-tag",
              name: "实验变量标注",
              card: {
                front: "一组渗透实验里，哪些量可以改变？",
                back: "研究者主动改变的是自变量，测得的细胞变化是因变量，其余保持一致的量是无关变量。",
                image: ""
              },
              hint: "问“谁被改变、谁被测量、谁保持不变”。",
              alt_explanation: "自变量是操控旋钮；因变量是指针读数；无关变量是需要固定的背景条件。",
              questions: [
                {
                  kind: "tag",
                  role: "learn",
                  stem: "给实验叙述中的变量词片标注角色。",
                  tags: ["自变量", "因变量", "无关变量"],
                  segments: [
                    { t: "在" },
                    { t: "相同温度", tag: "无关变量" },
                    { t: "下，研究者改变" },
                    { t: "蔗糖溶液浓度", tag: "自变量" },
                    { t: "，测量" },
                    { t: "红细胞体积", tag: "因变量" },
                    { t: "的变化。" }
                  ],
                  explain: "浓度被主动改变；体积被测量；温度保持相同。",
                  related: ["demo-find-error"]
                }
              ]
            },
            {
              id: "demo-find-error",
              name: "找出实验步骤中的错误",
              card: {
                front: "比较不同浓度处理时，为什么要保持其他条件一致？",
                back: "控制无关变量，才能把结果差异主要归因于浓度变化。",
                image: ""
              },
              hint: "寻找会让不同组失去可比性的步骤。",
              alt_explanation: "实验组之间除了自变量外，其他条件都应对齐。",
              questions: [
                {
                  kind: "find_error",
                  role: "learn",
                  stem: "以下为观察红细胞渗透现象的步骤。勾选所有不合理之处。",
                  steps: [
                    "配制不同浓度的蔗糖溶液",
                    "每组取等量、同种、同状态的红细胞悬液",
                    "不同组分别在 5 ℃、25 ℃、37 ℃ 下静置",
                    "记录红细胞形态变化",
                    "各组细胞悬液的初始浓度不必记录"
                  ],
                  wrong: [2, 4],
                  explain: "温度应保持一致；初始细胞状态是必须记录和控制的无关变量。",
                  related: ["demo-tag"]
                }
              ]
            }
          ]
        }
      ],
      final: [
        {
          kind: "choice",
          role: "final",
          stem: "某植物细胞在低温、缺氧条件下仍能维持细胞内 K⁺ 浓度高于环境。若加入载体抑制剂后 K⁺ 积累停止，最合理的结论是？",
          options: [
            "K⁺ 通过自由扩散进入细胞",
            "K⁺ 的逆浓度积累依赖特定载体，并需要代谢提供能量",
            "细胞膜对所有离子完全不通透",
            "缺氧一定会导致细胞立即死亡"
          ],
          answer: 1,
          option_notes: [
            "逆浓度积累不符合自由扩散。",
            "载体抑制与供能条件共同支持主动运输。",
            "选择透过不等于完全不通透。",
            "短时间内缺氧不一定立即致死。",
          ],
          explain: "载体抑制停止积累，说明特定载体参与；逆浓度且依赖代谢，支持主动运输。",
          related: ["demo-choice", "demo-classify", "demo-steps"]
        }
      ],
      summary_md: "## 本节回顾\n\n- 运输方式要同时看 **浓度梯度、载体和能量**。\n- 水的净移动方向：从水势高到水势低。\n- 低渗溶液中的动物细胞会吸水，高渗时会失水。\n- 实验结论必须建立在 **单一变量与可比对照** 上。\n\n> 能用自己的话解释“为什么”，比只记住结论更重要。",
      images: [
        {
          file: "demo-cell-transport.png",
          desc: "细胞膜运输方式示意图（用于检查缺图占位，不影响答题）"
        }
      ]
    };
  }

  async function openDemo() {
    try {
      const result = await Data.importData(demoData(), "learn");
      result.material.mode = "learn";
      result.material.studyMode = "learn";
      result.material.data.mode = "learn";
      await DB.saveMaterial(result.material);
      app.activeMaterialId = result.material.id;
      app.activeMaterial = result.material;
      await loadLibrary();
      await openMaterial(result.material.id, { markOpened: false });
      showToast("十题型示例已准备好，可先体验缺图占位。", "success", 5000);
    } catch (error) {
      console.error(error);
      showToast(`示例载入失败：${error.message}`, "error", 6000);
    }
  }

  function bindEvents() {
    $("brandHomeBtn").addEventListener("click", (event) => {
      event.preventDefault();
      if (app.engine && app.engine.state) app.engine.stop(false);
      app.reviewContext = null;
      showView("home");
    });
    $("mobileSidebarBtn").addEventListener("click", () => $("sidebar").classList.add("is-open"));
    $("closeSidebarBtn").addEventListener("click", () => $("sidebar").classList.remove("is-open"));

    [
      "newImportBtn", "newImportTopBtn", "heroNewImportBtn", "recentImportBtn"
    ].forEach((id) => $(id).addEventListener("click", () => openImport("learn")));
    $("reviewImportBtn").addEventListener("click", () => openImport("review"));

    document.querySelectorAll("[data-import-mode]").forEach((element) => {
      element.addEventListener("click", () => {
        app.importMode = element.dataset.importMode;
        document.querySelectorAll("[data-import-mode]").forEach((buttonElement) => {
          buttonElement.classList.toggle("is-active", buttonElement === element);
        });
      });
    });

    $("jsonFileInput").addEventListener("change", (event) => readJsonFile(event.target.files[0]));
    $("confirmImportBtn").addEventListener("click", confirmImport);
    const dropZone = $("jsonDropZone");
    ["dragenter", "dragover"].forEach((eventName) => {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.add("is-dragging");
      });
    });
    ["dragleave", "drop"].forEach((eventName) => {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.remove("is-dragging");
      });
    });
    dropZone.addEventListener("drop", (event) => readJsonFile(event.dataTransfer.files[0]));

    $("newFolderBtn").addEventListener("click", () => createFolder(null));
    $("sidebarCollapseBtn").addEventListener("click", () => {
      setSidebarCollapsed(!app.sidebarCollapsed);
    });
    ["startAllReviewBtn", "startAllReviewTopBtn", "todayDueTopBtn"].forEach((id) => {
      $(id).addEventListener("click", startAllReview);
    });
    $("mistakeBookBtn").addEventListener("click", openMistakesView);
    $("mistakesBackBtn").addEventListener("click", () => {
      if (app.engine && app.engine.state) app.engine.stop(false);
      app.reviewContext = null;
      showView("home");
    });
    $("startWrongReviewTopBtn").addEventListener("click", () => startWrongReview());

    $("courseBackBtn").addEventListener("click", () => showView("home"));
    $("courseStartLearnBtn").addEventListener("click", () => {
      if (!app.activeMaterial) return;
      const stats = materialStats(app.activeMaterial);
      if (!stats.levels) return;
      if (stats.firstUnpassedPointId) {
        startEngine(app.activeMaterial, "learn", stats.firstUnpassedPointId, false);
        return;
      }
      restartLearning(app.activeMaterial);
    });
    $("courseStartReviewBtn").addEventListener("click", () => {
      if (app.activeMaterial) startEngine(app.activeMaterial, "review", null, false);
    });
    $("courseManageImagesBtn").addEventListener("click", () => {
      if (app.activeMaterial) openMissingImages(app.activeMaterial.id);
    });
    $("courseMemoryBtn").addEventListener("click", () => {
      if (app.activeMaterial) openMemoryList(app.activeMaterial);
    });
    $("startFinalBtn").addEventListener("click", () => {
      if (app.activeMaterial) startEngine(app.activeMaterial, "review", null, true);
    });
    $("engineExitBtn").addEventListener("click", exitEngine);
    $("engineHintBtn").addEventListener("click", () => {
      if (app.engine && app.engine.state) app.engine.toggleHint();
    });

    $("themeToggleBtn").addEventListener("click", toggleTheme);
    $("engineThemeBtn").addEventListener("click", toggleTheme);
    $("petTopBtn").addEventListener("click", (event) => {
      event.preventDefault();
      if (app.engine && app.engine.state) app.engine.stop(false);
      app.reviewContext = null;
      showView("pet");
    });
    $("settingsBtn").addEventListener("click", openSettings);
    if ($("sidebarSettingsBtn")) $("sidebarSettingsBtn").addEventListener("click", openSettings);
    $("settingsModal").addEventListener("click", (event) => {
      const themeChoice = event.target.closest("[data-theme-choice]");
      if (themeChoice) applyTheme(themeChoice.dataset.themeChoice);
      const sizeChoice = event.target.closest("[data-font-size-choice]");
      if (sizeChoice) applyFontSize(sizeChoice.dataset.fontSizeChoice);
      const fontUpload = event.target.closest("[data-font-upload]");
      if (fontUpload) {
        const input = $(fontUpload.dataset.fontUpload === "en" ? "fontFileEn" : "fontFileCn");
        if (input) input.click();
      }
      const fontReset = event.target.closest("[data-font-reset]");
      if (fontReset) resetUserFont(fontReset.dataset.fontReset);
      if (event.target.closest("#exportBackupBtn")) exportAllData(event.target.closest("#exportBackupBtn"));
      if (event.target.closest("#importBackupBtn")) {
        const input = $("backupFileInput");
        if (input) input.click();
      }
    });
    $("settingsModal").addEventListener("change", (event) => {
      if (event.target.id === "speechAutoReadToggle") {
        applySpeechAutoRead(event.target.checked);
        showToast(
          event.target.checked ? "已开启卡片自动朗读。" : "已关闭卡片自动朗读。",
          "success",
          2800
        );
      }
      if (event.target.id === "fontFileEn") uploadUserFont("en", event.target.files[0]);
      if (event.target.id === "fontFileCn") uploadUserFont("cn", event.target.files[0]);
      if (event.target.id === "backupFileInput") importBackupFile(event.target.files[0]);
    });

    $("missingImagesBtn").addEventListener("click", () => openMissingImages());
    $("missingImagesTopBtn").addEventListener("click", () => openMissingImages());
    $("uploadImagesBtn").addEventListener("click", () => $("imagesFileInput").click());
    $("imagesFileInput").addEventListener("change", (event) => uploadMissingImages(event.target.files));
    $("confirmMoveBtn").addEventListener("click", confirmMoveMaterial);
    $("copyMemoryBtn").addEventListener("click", () => {
      copyPlainText(app.memoryRaw).then(() => showToast("必背清单已复制。", "success"))
        .catch(() => showToast("复制失败，请手动选择内容。", "error"));
    });

    $("demoBtn").addEventListener("click", openDemo);
    $("heroDemoBtn").addEventListener("click", openDemo);

    document.querySelectorAll("[data-close-modal]").forEach((element) => {
      element.addEventListener("click", () => hideModal(element.dataset.closeModal));
    });
    $("modalBackdrop").addEventListener("click", () => {
      const modal = Array.from(document.querySelectorAll(".modal:not(.is-hidden)")).pop();
      if (modal) hideModal(modal.id);
    });
    document.addEventListener("click", (event) => {
      if (app.floatingMenu && !app.floatingMenu.contains(event.target)) closeFloatingMenu();
    });
    window.addEventListener("resize", closeFloatingMenu);
    window.addEventListener("scroll", closeFloatingMenu, true);

    $("promptModalConfirm").addEventListener("click", () => {
      const value = $("promptModalInput").value;
      const resolver = app.promptResolver;
      app.promptResolver = null;
      hideModal("promptModal");
      if (resolver) resolver(value);
    });
    $("promptModalInput").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        $("promptModalConfirm").click();
      }
    });
    $("confirmModalOk").addEventListener("click", () => {
      const resolver = app.confirmResolver;
      app.confirmResolver = null;
      hideModal("confirmModal");
      if (resolver) resolver(true);
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        const modal = Array.from(document.querySelectorAll(".modal:not(.is-hidden)")).pop();
        if (modal) hideModal(modal.id);
      }
    });
  }

  async function init() {
    try {
      await DB.open();
      ensureSidebarSettingsButton();
      renderSettingsPanel();
      const [theme, fontSize, speechAutoRead, expandedFolders, collapsed] = await Promise.all([
        DB.getSetting("theme", "night"),
        DB.getSetting("fontSize", 16),
        DB.getSetting("speechAutoRead", false),
        DB.getSetting("expandedFolders", []),
        DB.getSetting("sidebarCollapsed", false)
      ]);
      applyTheme(theme);
      applyFontSize(fontSize);
      applySpeechAutoRead(speechAutoRead);
      app.expandedFolders = new Set(Array.isArray(expandedFolders) ? expandedFolders : []);
      setSidebarCollapsed(Boolean(collapsed));
      await loadStoredFonts();
      setupGame();
      setupEngine();
      bindEvents();
      await loadLibrary();
      showView("home");
      await checkBackupReminder();
    } catch (error) {
      console.error(error);
      showToast(`本地数据库初始化失败：${error.message}`, "error", 10000);
    }
  }

  BioApp.App = {
    showToast,
    init,
    openDemo,
    demoData,
    reviewFolder,
    setReviewFolderHandler(handler) {
      app.reviewFolderHandler = typeof handler === "function" ? handler : null;
    },
    get state() {
      return app;
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    window.setTimeout(init, 0);
  }
})();
