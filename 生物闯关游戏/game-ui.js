(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;
  const Game = BioApp.Game;

  const options = {
    navigate: null,
    notify: null
  };
  let initialized = false;
  let unsubscribe = null;
  let summaryObserver = null;
  let currentView = "";
  let activeShopTab = "consumables";
  let sessionRewards = {};

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function finite(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function currencyById(config, id) {
    return (config.currencies || []).find((currency) => currency.id === id) || null;
  }

  function attributeById(config, id) {
    return (config.attributes || []).find((attribute) => attribute.id === id) || null;
  }

  function roleById(config, id) {
    return (config.roles || []).find((role) => role.id === id) || null;
  }

  function formatPercent(ratio) {
    const value = finite(ratio, 0) * 100;
    const rounded = Math.round(value * 100) / 100;
    return `${rounded}%`;
  }

  function mediaSource(mediaId) {
    if (!mediaId || !BioApp.GameMedia || typeof BioApp.GameMedia.getRenderSource !== "function") {
      return null;
    }
    try {
      return BioApp.GameMedia.getRenderSource(mediaId);
    } catch (error) {
      console.warn("养成媒体读取失败，已回退为图标。", error);
      return null;
    }
  }

  function renderIcon(icon) {
    const raw = String(icon == null ? "" : icon).trim();
    if (raw.startsWith("media:")) {
      const source = mediaSource(raw.slice(6));
      if (source && source.url) {
        return `<img class="game-icon-media" src="${escapeHtml(source.url)}" alt="" data-icon-fallback="❔">`;
      }
      return '<span class="game-icon" aria-hidden="true">❔</span>';
    }
    return `<span class="game-icon" aria-hidden="true">${escapeHtml(raw || "❔")}</span>`;
  }

  function avatarMarkup(form, className) {
    const emoji = String(form && form.emoji || "🐣").trim() || "🐣";
    const base = `game-avatar${className ? ` ${className}` : ""}`;
    const media = form && form.mediaId ? mediaSource(form.mediaId) : null;
    if (media && media.url) {
      const kind = String(media.kind || "image");
      const motion = kind === "gif" || kind === "video";
      if (kind === "video") {
        return `<span class="${base}${motion ? " is-motion" : ""}" data-avatar-emoji="${escapeHtml(emoji)}">
          <video class="game-avatar-media" autoplay loop muted playsinline preload="metadata" src="${escapeHtml(media.url)}"></video>
        </span>`;
      }
      return `<span class="${base}${motion ? " is-motion" : " is-static"}" data-avatar-emoji="${escapeHtml(emoji)}">
        <img class="game-avatar-media" src="${escapeHtml(media.url)}" alt="">
      </span>`;
    }
    return `<span class="${base} is-emoji"><span class="game-avatar-emoji" aria-hidden="true">${escapeHtml(emoji)}</span></span>`;
  }

  function bindMediaFallbacks(root) {
    if (!root) return;
    root.querySelectorAll("img.game-icon-media").forEach((image) => {
      image.addEventListener("error", () => {
        const fallback = document.createElement("span");
        fallback.className = "game-icon";
        fallback.setAttribute("aria-hidden", "true");
        fallback.textContent = image.dataset.iconFallback || "❔";
        image.replaceWith(fallback);
      }, { once: true });
    });
    root.querySelectorAll(".game-avatar[data-avatar-emoji]").forEach((avatar) => {
      const media = avatar.querySelector("img, video");
      if (!media) return;
      const fallback = () => {
        avatar.className = "game-avatar is-emoji";
        avatar.innerHTML = `<span class="game-avatar-emoji" aria-hidden="true">${escapeHtml(avatar.dataset.avatarEmoji || "🐣")}</span>`;
      };
      media.addEventListener("error", fallback, { once: true });
    });
  }

  function effectsText(config, effectMap) {
    const pieces = [];
    (config.attributes || []).forEach((attribute) => {
      const value = finite(effectMap && effectMap[attribute.id], 0);
      if (value <= 0) return;
      pieces.push(`${attribute.name} +${value}`);
    });
    return pieces;
  }

  function effectsMarkup(config, effectMap) {
    const pieces = effectsText(config, effectMap);
    if (!pieces.length) return '<span class="game-muted">无属性变化</span>';
    return pieces.map((piece) => `<span class="game-effect">${escapeHtml(piece)}</span>`).join("");
  }

  function costMarkup(config, cost) {
    const pieces = Object.entries(cost || {})
      .filter(([, amount]) => finite(amount, 0) > 0)
      .map(([currencyId, amount]) => {
        const currency = currencyById(config, currencyId);
        const icon = currency ? currency.icon : "❔";
        return `<span class="game-price-part">${renderIcon(icon)}<span>${Math.ceil(finite(amount, 0))}</span></span>`;
      });
    return pieces.length ? pieces.join("") : '<span class="game-price-part">免费</span>';
  }

  function updateTopChrome(snapshot) {
    const wallet = $("gameWallet");
    const topButton = $("petTopBtn");
    const enginePet = $("enginePet");
    if (!snapshot) {
      if (wallet) wallet.classList.add("is-hidden");
      if (topButton) {
        topButton.disabled = true;
        topButton.title = "养成功能不可用";
      }
      if (enginePet) enginePet.classList.add("is-hidden");
      return;
    }
    const { config, save } = snapshot;
    if (wallet) {
      wallet.classList.remove("is-hidden");
      wallet.innerHTML = (config.currencies || []).map((currency) => {
        const amount = finite(save.wallet && save.wallet[currency.id], 0);
        return `<span class="wallet-pill${currency.rare ? " is-rare" : ""}" data-wallet-currency="${escapeHtml(currency.id)}" title="${escapeHtml(currency.name)}">
          ${renderIcon(currency.icon)}<span class="wallet-amount">${amount}</span>
        </span>`;
      }).join("");
      bindMediaFallbacks(wallet);
    }
    const form = Game.avatarFormFor(config, save);
    if (topButton) {
      topButton.disabled = false;
      const avatar = $("petTopAvatar");
      const level = $("petTopLevel");
      if (avatar) avatar.textContent = form.emoji || "🐣";
      if (level) level.textContent = `Lv.${save.level}`;
      topButton.setAttribute("aria-label", `打开小人，当前 Lv.${save.level}`);
      topButton.title = `我的小人 · ${form.label || "当前阶段"}`;
    }
    if (enginePet) {
      enginePet.classList.remove("is-hidden");
      enginePet.innerHTML = avatarMarkup(form, "game-avatar-mini");
      enginePet.title = `${form.label || "小人"} Lv.${save.level}`;
      bindMediaFallbacks(enginePet);
    }
  }

  function renderDisabled(mountId) {
    const mount = $(mountId);
    if (!mount) return;
    mount.innerHTML = '<article class="panel game-disabled-panel"><h2>养成功能暂时不可用</h2><p>学习功能不受影响，可以返回继续闯关。</p></article>';
  }

  function renderPet(snapshot) {
    const mount = $("petMount");
    if (!mount) return;
    const { config, save, persistent } = snapshot;
    const progress = Game.levelProgress(config, save);
    const form = Game.avatarFormFor(config, save);
    const attributeValues = (config.attributes || []).map((attribute) =>
      Math.max(0, finite(save.attributes && save.attributes[attribute.id], 0))
    );
    const maxAttribute = Math.max(0, ...attributeValues);
    const statCurrencies = (config.currencies || []).map((currency) => {
      const amount = finite(save.stats && save.stats.totalEarned && save.stats.totalEarned[currency.id], 0);
      return `<span class="game-stat-currency">${renderIcon(currency.icon)} ${amount}</span>`;
    }).join("");
    const furnitureCount = (config.items || []).filter((item) => {
      return !item.consumable && Boolean(save.furniture && save.furniture[item.id]);
    }).length;
    const attributesMarkup = (config.attributes || []).map((attribute) => {
      const value = Math.max(0, finite(save.attributes && save.attributes[attribute.id], 0));
      const width = maxAttribute > 0 ? Math.min(100, (value / maxAttribute) * 100) : 0;
      const role = roleById(config, attribute.role);
      const roleName = role ? role.name : "未分配";
      const roleBonus = role ? value * Math.max(0, finite(role.perPoint, 0)) : 0;
      const roleEffectLabel = role && role.id === "rare"
        ? "稀有掉率"
        : (role && role.id === "growth"
          ? "喂养收益"
          : (role ? role.name : ""));
      const roleLine = role
        ? `职能：${roleName} · 当前 +${formatPercent(roleBonus)} ${roleEffectLabel}`
        : `职能：${roleName}`;
      return `
        <div class="game-attribute-row">
          <div class="game-attribute-head">
            <span class="game-attribute-name">${renderIcon(attribute.icon)} <strong>${escapeHtml(attribute.name)}</strong></span>
            <strong class="game-attribute-value">${value}</strong>
          </div>
          <div class="game-attribute-bar" aria-hidden="true"><i style="width:${width}%"></i></div>
          <p class="game-attribute-role">${escapeHtml(roleLine)}</p>
        </div>
      `;
    }).join("");
    const storageWarning = persistent
      ? ""
      : '<p class="game-storage-warning" role="status">当前浏览器无法保存养成进度</p>';
    mount.innerHTML = `
      <header class="game-page-header">
        <div>
          <p class="eyebrow">COMPANION</p>
          <h1>我的小人</h1>
          <p>答题赚取货币，用心喂养，让小生物和你一起成长。</p>
        </div>
      </header>
      <div class="game-pet-layout">
        <section class="panel game-avatar-card" aria-label="小人形象和等级">
          <div class="game-avatar-stage">
            <span class="pill accent">${escapeHtml(form.label || "当前阶段")}</span>
            ${avatarMarkup(form, "game-avatar-large")}
          </div>
          <div class="game-level-title"><strong>Lv.${progress.level}</strong><span>${progress.total} 点成长值</span></div>
          <div class="game-level-track" role="progressbar" aria-label="等级进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progress.percent)}">
            <i style="width:${progress.percent}%"></i>
          </div>
          <p class="game-level-copy">距 Lv.${progress.nextLevel} 还差 ${progress.pointsToNext} 点</p>
        </section>
        <section class="panel game-attributes-card" aria-labelledby="gameAttributesTitle">
          <div class="game-section-heading">
            <div>
              <p class="eyebrow">ATTRIBUTES</p>
              <h2 id="gameAttributesTitle">成长属性</h2>
            </div>
            <span class="pill">自动升级</span>
          </div>
          <div class="game-attributes-list">${attributesMarkup}</div>
          <div class="game-primary-actions">
            <button class="button button-primary" type="button" data-game-nav="room">进入房间</button>
            <button class="button button-secondary" type="button" data-game-nav="shop">商店</button>
            <button class="button button-ghost" type="button" data-game-nav="bag">背包</button>
          </div>
        </section>
      </div>
      <section class="panel game-stats-card" aria-label="养成统计">
        <div class="game-stat-main">
          <span>答对 <strong>${save.stats.totalCorrect}</strong> / 答题 <strong>${save.stats.totalPlayed}</strong></span>
          <span class="game-stat-dot">·</span>
          <span>累计 ${statCurrencies || "—"}</span>
          <span class="game-stat-dot">·</span>
          <span>学习 <strong>${save.stats.playDays}</strong> 天</span>
          <span class="game-stat-dot">·</span>
          <span>家具 <strong>${furnitureCount}</strong> 件</span>
        </div>
        ${storageWarning}
      </section>
    `;
    bindMediaFallbacks(mount);
  }

  function renderRoom(snapshot) {
    const mount = $("roomMount");
    if (!mount) return;
    const { config, save } = snapshot;
    const owned = (config.items || []).filter((item) => {
      return !item.consumable && Boolean(save.furniture && save.furniture[item.id]);
    });
    const rows = owned.map((item) => `
      <li class="game-room-row">
        <span class="game-item-icon is-large">${renderIcon(item.icon)}</span>
        <div class="game-room-copy">
          <strong>${escapeHtml(item.name)}</strong>
          <div class="game-effect-list">${effectsMarkup(config, item.effect)}</div>
        </div>
        <span class="pill">永久</span>
      </li>
    `).join("");
    mount.innerHTML = `
      <div class="game-toolbar">
        <button class="button button-ghost compact" type="button" data-game-nav="pet">← 返回小人</button>
        <div class="game-toolbar-actions">
          <button class="button button-secondary compact" type="button" data-game-nav="bag">背包</button>
          <button class="button button-primary compact" type="button" data-game-nav="shop">去商店添置</button>
        </div>
      </div>
      <header class="game-page-header">
        <div>
          <p class="eyebrow">MY ROOM</p>
          <h1>🏠 我的房间</h1>
          <p>每一件家具都会永久提升小人的属性。</p>
        </div>
      </header>
      <section class="panel game-room-panel">
        ${rows
          ? `<ul class="game-room-list">${rows}</ul>`
          : '<div class="game-empty"><div class="game-empty-icon" aria-hidden="true">🏠</div><h2>房间还空着，去商店看看吧。</h2><button class="button button-primary" type="button" data-game-nav="shop">去商店添置</button></div>'}
      </section>
    `;
    bindMediaFallbacks(mount);
  }

  function purchaseButton(config, save, item) {
    const state = Game.itemPurchaseState(config, save, item.id);
    if (state.code === "owned") {
      return `<button class="button button-ghost compact is-owned" type="button" disabled>已拥有</button>`;
    }
    if (state.code === "locked") {
      return `<button class="button button-ghost compact is-locked" type="button" disabled>Lv.${state.unlockLevel} 解锁</button>`;
    }
    if (state.code === "insufficient") {
      const labels = state.shortfalls.map((shortfall) => {
        const currency = currencyById(config, shortfall.currencyId);
        const icon = currency ? currency.icon : "❔";
        return `<span class="game-shortfall">还差 ${renderIcon(icon)} ${shortfall.amount}</span>`;
      }).join("");
      return `<button class="button button-ghost compact is-short" type="button" disabled>${labels}</button>`;
    }
    return `<button class="button button-primary compact" type="button" data-game-action="buy" data-item-id="${escapeHtml(item.id)}">购买</button>`;
  }

  function renderShop(snapshot) {
    const mount = $("shopMount");
    if (!mount) return;
    const { config, save } = snapshot;
    const tab = activeShopTab === "furniture" ? "furniture" : "consumables";
    const items = (config.items || []).filter((item) =>
      tab === "consumables" ? item.consumable : !item.consumable
    );
    const cards = items.map((item) => `
      <article class="panel game-item-card">
        <div class="game-item-topline">
          <span class="game-item-icon">${renderIcon(item.icon)}</span>
          <span class="pill">${item.consumable ? "消耗品" : "永久家具"}</span>
        </div>
        <div>
          <h2>${escapeHtml(item.name)}</h2>
          <div class="game-effect-list">${effectsMarkup(config, item.effect)}</div>
        </div>
        <div class="game-item-footer">
          <div class="game-price" aria-label="价格">${costMarkup(config, item.cost)}</div>
          ${purchaseButton(config, save, item)}
        </div>
      </article>
    `).join("");
    mount.innerHTML = `
      <div class="game-toolbar">
        <button class="button button-ghost compact" type="button" data-game-nav="pet">← 返回小人</button>
        <div class="game-toolbar-actions">
          <button class="button button-secondary compact" type="button" data-game-nav="bag">背包</button>
          <button class="button button-ghost compact" type="button" data-game-nav="room">房间</button>
        </div>
      </div>
      <header class="game-page-header">
        <div>
          <p class="eyebrow">SHOP</p>
          <h1>养成商店</h1>
          <p>用答对题目赚来的知识币，补充食物和永久家具。</p>
        </div>
      </header>
      <div class="game-shop-tabs" role="tablist" aria-label="商品分区">
        <button type="button" role="tab" aria-selected="${tab === "consumables"}" class="${tab === "consumables" ? "is-active" : ""}" data-shop-tab="consumables">消耗品</button>
        <button type="button" role="tab" aria-selected="${tab === "furniture"}" class="${tab === "furniture" ? "is-active" : ""}" data-shop-tab="furniture">家具</button>
      </div>
      <section class="panel game-shop-panel" role="tabpanel">
        ${cards
          ? `<div class="game-item-grid">${cards}</div>`
          : '<div class="game-empty"><h2>这个分区暂时没有商品。</h2></div>'}
      </section>
    `;
    bindMediaFallbacks(mount);
  }

  function renderBag(snapshot) {
    const mount = $("bagMount");
    if (!mount) return;
    const { config, save } = snapshot;
    const rows = (config.items || []).filter((item) => {
      return item.consumable && finite(save.inventory && save.inventory[item.id], 0) > 0;
    });
    const rowsMarkup = rows.map((item) => {
      const quantity = Math.floor(finite(save.inventory[item.id], 0));
      const preview = Game.previewFeed(config, save, item.id) || { effects: {} };
      const secondCount = Math.min(10, quantity);
      return `
        <li class="game-bag-row" data-bag-item="${escapeHtml(item.id)}">
          <span class="game-item-icon is-large">${renderIcon(item.icon)}</span>
          <div class="game-bag-copy">
            <div class="game-bag-title"><strong>${escapeHtml(item.name)}</strong><span class="pill">×${quantity}</span></div>
            <div class="game-effect-list" aria-label="计入成长加成后的单次效果">${effectsMarkup(config, preview.effects)}</div>
          </div>
          <div class="game-bag-actions">
            <button class="button button-primary compact" type="button" data-game-action="feed" data-item-id="${escapeHtml(item.id)}" data-feed-count="1">喂一个</button>
            ${quantity > 1
              ? `<button class="button button-secondary compact" type="button" data-game-action="feed" data-item-id="${escapeHtml(item.id)}" data-feed-count="${secondCount}">喂 ×${secondCount}</button>`
              : ""}
          </div>
        </li>
      `;
    }).join("");
    mount.innerHTML = `
      <div class="game-toolbar">
        <button class="button button-ghost compact" type="button" data-game-nav="pet">← 返回小人</button>
        <div class="game-toolbar-actions">
          <button class="button button-secondary compact" type="button" data-game-nav="room">房间</button>
          <button class="button button-ghost compact" type="button" data-game-nav="shop">商店</button>
        </div>
      </div>
      <header class="game-page-header">
        <div>
          <p class="eyebrow">BACKPACK</p>
          <h1>背包</h1>
          <p>效果预览已经计入当前“成长”职能加成；批量喂养会逐个结算。</p>
        </div>
      </header>
      <section class="panel game-bag-panel">
        ${rows.length
          ? `
            <div class="game-bag-head">
              <strong>可用消耗品</strong>
              <button class="button button-primary compact" type="button" data-game-action="feed-all">一键喂养</button>
            </div>
            <ul class="game-bag-list">${rowsMarkup}</ul>
          `
          : '<div class="game-empty"><div class="game-empty-icon" aria-hidden="true">🎒</div><h2>背包空空的，去商店看看吧。</h2><button class="button button-primary" type="button" data-game-nav="shop">去商店</button></div>'}
      </section>
    `;
    bindMediaFallbacks(mount);
  }

  function render(viewName) {
    const name = String(viewName || "");
    currentView = name;
    const mounts = {
      pet: "petMount",
      room: "roomMount",
      shop: "shopMount",
      bag: "bagMount"
    };
    if (!mounts[name]) return;
    if (!Game || typeof Game.isAvailable !== "function" || !Game.isAvailable()) {
      renderDisabled(mounts[name]);
      return;
    }
    const snapshot = Game.getSnapshot();
    updateTopChrome(snapshot);
    if (name === "pet") renderPet(snapshot);
    else if (name === "room") renderRoom(snapshot);
    else if (name === "shop") renderShop(snapshot);
    else if (name === "bag") renderBag(snapshot);
  }

  function renderCurrentView() {
    if (currentView && ["pet", "room", "shop", "bag"].includes(currentView)) {
      render(currentView);
    } else {
      updateTopChrome(Game.getSnapshot());
    }
  }

  function showRewardFloats(reward) {
    if (!reward || !Array.isArray(reward.entries) || !reward.entries.length) return;
    const config = Game.getConfig();
    if (!config) return;
    reward.entries.forEach((entry, index) => {
      if (!entry || entry.amount <= 0) return;
      const currency = currencyById(config, entry.currencyId);
      if (!currency) return;
      const capsule = Array.from(document.querySelectorAll("[data-wallet-currency]"))
        .find((element) => element.dataset.walletCurrency === currency.id);
      if (!capsule) return;
      const rect = capsule.getBoundingClientRect();
      const float = document.createElement("div");
      float.className = `game-reward-float${entry.rare ? " is-rare" : ""}`;
      float.setAttribute("aria-hidden", "true");
      float.textContent = entry.rare ? `+${entry.amount} ${currency.icon}` : `+${entry.amount}`;
      float.style.left = `${rect.left + rect.width / 2}px`;
      float.style.top = `${rect.bottom + 4}px`;
      float.style.animationDelay = `${index * 130}ms`;
      document.body.appendChild(float);
      window.setTimeout(() => float.remove(), (entry.rare ? 1550 : 1150) + index * 130);
    });
  }

  function jumpEnginePet() {
    const pet = $("enginePet");
    if (!pet) return;
    pet.classList.remove("is-jump");
    void pet.offsetWidth;
    pet.classList.add("is-jump");
    window.setTimeout(() => pet.classList.remove("is-jump"), 520);
  }

  function observeSummary() {
    const mount = $("engineMount");
    if (!mount || typeof MutationObserver !== "function") return;
    summaryObserver = new MutationObserver(() => renderSummaryRewards());
    summaryObserver.observe(mount, { childList: true });
  }

  function renderSummaryRewards() {
    if (!Game || !Game.isAvailable()) return;
    const targets = [$("summaryGameRewards"), $("v2SummaryGameRewards")].filter(Boolean);
    if (!targets.length) return;
    const config = Game.getConfig();
    if (!config) return;
    const earned = (config.currencies || []).map((currency) => ({
      currency,
      amount: Math.max(0, Math.floor(finite(sessionRewards[currency.id], 0)))
    })).filter((entry) => entry.amount > 0);
    if (!earned.length) {
      targets.forEach((target) => {
        target.innerHTML = '<h3>本次收获</h3><p class="game-summary-empty">这次没有新收获，继续加油～</p>';
      });
      return;
    }
    const rows = earned.map((entry) => `
      <li class="${entry.currency.rare ? "is-rare" : ""}">
        ${renderIcon(entry.currency.icon)}
        <span>${escapeHtml(entry.currency.name)}</span>
        <strong>+${entry.amount}</strong>
        ${entry.currency.rare ? '<em>（稀有！）</em>' : ""}
      </li>
    `).join("");
    targets.forEach((target) => {
      target.innerHTML = `<h3>本次收获</h3><ul class="game-summary-list">${rows}</ul>`;
      bindMediaFallbacks(target);
    });
  }

  function beginSession() {
    sessionRewards = {};
    renderSummaryRewards();
  }

  function playSfx() {
    // 批次 B 会在这里接入 Web Audio 与自定义音效；批次 A 保持静音占位。
    return null;
  }

  function showLevelUp(level) {
    if (!Game || !Game.isAvailable()) return;
    const snapshot = Game.getSnapshot();
    if (!snapshot) return;
    const form = Game.avatarFormFor(snapshot.config, snapshot.save);
    const existing = $("gameLevelUpOverlay");
    if (existing) existing.remove();
    const overlay = document.createElement("div");
    overlay.id = "gameLevelUpOverlay";
    overlay.className = "game-levelup-overlay";
    overlay.setAttribute("aria-live", "polite");
    overlay.innerHTML = `
      <div class="game-levelup-burst">
        ${avatarMarkup(form, "game-avatar-levelup")}
        <strong>Lv.${Math.max(1, Math.floor(finite(level, 1)))}！</strong>
        <span>升级啦</span>
      </div>
    `;
    document.body.appendChild(overlay);
    bindMediaFallbacks(overlay);
    playSfx("levelup");
    window.setTimeout(() => overlay.remove(), 1420);
  }

  function showActionFloat(text, anchorRect, tone) {
    if (!text) return;
    const rect = anchorRect && anchorRect.width
      ? anchorRect
      : { left: window.innerWidth / 2 - 50, top: 92, width: 100, height: 1 };
    const float = document.createElement("div");
    float.className = `game-action-float${tone ? ` is-${tone}` : ""}`;
    float.setAttribute("aria-hidden", "true");
    float.textContent = text;
    float.style.left = `${Math.max(78, Math.min(window.innerWidth - 78, rect.left + rect.width / 2))}px`;
    float.style.top = `${Math.max(74, rect.top)}px`;
    document.body.appendChild(float);
    window.setTimeout(() => float.remove(), 1500);
  }

  function effectSummary(config, effects) {
    return effectsText(config, effects).join(" · ");
  }

  function handleClick(event) {
    if (!Game || !Game.isAvailable()) return;
    const nav = event.target.closest("[data-game-nav]");
    if (nav) {
      event.preventDefault();
      const destination = nav.dataset.gameNav;
      if (typeof options.navigate === "function") options.navigate(destination);
      return;
    }
    const tab = event.target.closest("[data-shop-tab]");
    if (tab) {
      activeShopTab = tab.dataset.shopTab === "furniture" ? "furniture" : "consumables";
      render("shop");
      return;
    }
    const action = event.target.closest("[data-game-action]");
    if (!action || action.disabled) return;
    const anchor = action.getBoundingClientRect();
    if (action.dataset.gameAction === "buy") {
      const itemId = action.dataset.itemId;
      const config = Game.getConfig();
      const item = config && config.items.find((entry) => entry.id === itemId);
      const result = Game.buyItem(itemId);
      if (!result || !result.ok) {
        if (typeof options.notify === "function") options.notify("购买失败，请检查余额和解锁条件。", "error");
        return;
      }
      showActionFloat(item && item.consumable ? "已放入背包" : "摆放好了", anchor, "success");
      playSfx("buy");
      return;
    }
    if (action.dataset.gameAction === "feed") {
      const count = Math.max(1, Math.floor(finite(action.dataset.feedCount, 1)));
      const result = Game.feedItem(action.dataset.itemId, count);
      if (!result || !result.ok) {
        if (typeof options.notify === "function") options.notify("背包数量不足，无法喂养。", "error");
        return;
      }
      const config = Game.getConfig();
      showActionFloat(effectSummary(config, result.effects) || "喂养成功", anchor, "success");
      playSfx("feed");
      return;
    }
    if (action.dataset.gameAction === "feed-all") {
      const result = Game.feedAll();
      if (!result || !result.ok) {
        if (typeof options.notify === "function") options.notify("背包里没有可以喂养的东西。", "info");
        return;
      }
      const config = Game.getConfig();
      showActionFloat(effectSummary(config, result.effects) || "全部喂养完成", anchor, "success");
      playSfx("feed");
    }
  }

  function handleGameChange(change) {
    if (!initialized || !Game.isAvailable()) return;
    const snapshot = Game.getSnapshot();
    if (!snapshot) return;
    updateTopChrome(snapshot);
    if (change && change.type === "answer") {
      const reward = change.reward;
      if (reward && Array.isArray(reward.entries) && reward.entries.length) {
        reward.entries.forEach((entry) => {
          sessionRewards[entry.currencyId] = finite(sessionRewards[entry.currencyId], 0) + entry.amount;
        });
        showRewardFloats(reward);
        jumpEnginePet();
        playSfx(reward.entries.some((entry) => entry.rare) ? "correctRare" : "correct");
      }
      renderSummaryRewards();
      return;
    }
    if (change && ["buy", "feed", "feed_all"].includes(change.type)) {
      renderCurrentView();
      if (change.leveledUp && change.result) showLevelUp(change.result.newLevel);
      return;
    }
    if (change && change.type === "read" && ["pet", "room", "shop", "bag"].includes(currentView)) {
      renderCurrentView();
    }
  }

  function init(initOptions) {
    const settings = initOptions || {};
    options.navigate = typeof settings.navigate === "function" ? settings.navigate : null;
    options.notify = typeof settings.notify === "function" ? settings.notify : null;
    if (initialized) return;
    initialized = true;
    document.addEventListener("click", handleClick);
    unsubscribe = Game && typeof Game.subscribe === "function"
      ? Game.subscribe(handleGameChange)
      : null;
    observeSummary();
    if (Game && Game.isAvailable()) updateTopChrome(Game.getSnapshot());
  }

  function setUnavailable() {
    initialized = true;
    updateTopChrome(null);
    ["petMount", "roomMount", "shopMount", "bagMount"].forEach((id) => {
      if ($(id)) renderDisabled(id);
    });
  }

  BioApp.GameUI = {
    init,
    render,
    beginSession,
    renderSummaryRewards,
    renderIcon,
    setUnavailable,
    playSfx,
    get currentView() {
      return currentView;
    },
    _destroy() {
      if (unsubscribe) unsubscribe();
      if (summaryObserver) summaryObserver.disconnect();
      unsubscribe = null;
      summaryObserver = null;
      initialized = false;
    }
  };
})();
