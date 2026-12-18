(function () {
  "use strict";

  window.BioApp = window.BioApp || {};
  const BioApp = window.BioApp;

  const ALLOWED_TAGS = new Set([
    "A", "BLOCKQUOTE", "BR", "CODE", "DEL", "EM", "H1", "H2", "H3", "H4", "H5", "H6",
    "HR", "LI", "MARK", "OL", "P", "PRE", "S", "SPAN", "STRONG", "SUB", "SUP", "TABLE",
    "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL"
  ]);
  const DROP_WITH_CONTENT = new Set([
    "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "LINK", "META", "SVG", "MATH",
    "FORM", "INPUT", "BUTTON", "TEXTAREA", "SELECT", "VIDEO", "AUDIO", "CANVAS"
  ]);
  const ALLOWED_ATTRIBUTES = {
    A: new Set(["href", "title"]),
    OL: new Set(["start"]),
    TH: new Set(["colspan", "rowspan"]),
    TD: new Set(["colspan", "rowspan"])
  };

  let imageObjectUrlCache = new Map();
  let imageLoadVersion = new WeakMap();
  let renderCounter = 0;

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function isSafeHref(href) {
    const value = String(href || "").trim();
    if (!value) return false;
    if (value.startsWith("#")) return true;
    return /^(https?:|mailto:)/i.test(value);
  }

  function extractMath(source) {
    const input = String(source == null ? "" : source);
    const formulas = [];
    let output = "";
    let index = 0;

    function token(expression, displayMode) {
      const id = `BQMATHTOKEN${renderCounter}N${formulas.length}X`;
      formulas.push({ expression, displayMode, token: id });
      return id;
    }

    while (index < input.length) {
      const char = input[index];

      if (char === "\\") {
        output += input.slice(index, index + 2);
        index += 2;
        continue;
      }

      if (char === "`") {
        let runLength = 1;
        while (input[index + runLength] === "`") runLength += 1;
        const ticks = "`".repeat(runLength);
        const closing = input.indexOf(ticks, index + runLength);
        if (closing !== -1) {
          output += input.slice(index, closing + runLength);
          index = closing + runLength;
          continue;
        }
        output += ticks;
        index += runLength;
        continue;
      }

      if (char === "$") {
        const isBlock = input[index + 1] === "$";
        const delimiter = isBlock ? "$$" : "$";
        const contentStart = index + delimiter.length;
        let closing = -1;

        for (let cursor = contentStart; cursor < input.length; cursor += 1) {
          if (input[cursor] === "\\") {
            cursor += 1;
            continue;
          }
          if (input.startsWith(delimiter, cursor)) {
            closing = cursor;
            break;
          }
        }

        if (closing !== -1 && closing > contentStart) {
          const expression = input.slice(contentStart, closing).trim();
          if (expression) {
            output += token(expression, isBlock);
            index = closing + delimiter.length;
            continue;
          }
        }
      }

      output += char;
      index += 1;
    }

    renderCounter += 1;
    return { text: output, formulas };
  }

  function sanitizeNode(parent) {
    Array.from(parent.childNodes).forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) return;
      if (node.nodeType !== Node.ELEMENT_NODE) {
        node.remove();
        return;
      }

      const tag = node.tagName.toUpperCase();
      if (DROP_WITH_CONTENT.has(tag)) {
        node.remove();
        return;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        sanitizeNode(node);
        const fragment = document.createDocumentFragment();
        while (node.firstChild) fragment.appendChild(node.firstChild);
        node.replaceWith(fragment);
        return;
      }

      Array.from(node.attributes).forEach((attribute) => {
        const allowed = ALLOWED_ATTRIBUTES[tag];
        const name = attribute.name.toLowerCase();
        if (!allowed || !allowed.has(name)) {
          node.removeAttribute(attribute.name);
        }
      });

      if (tag === "A") {
        const href = node.getAttribute("href");
        if (!isSafeHref(href)) {
          node.removeAttribute("href");
        } else {
          node.setAttribute("rel", "noopener noreferrer");
          if (!href.startsWith("#")) node.setAttribute("target", "_blank");
        }
      }

      sanitizeNode(node);
    });
  }

  function sanitizeMarkdownHtml(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    sanitizeNode(template.content);
    return template;
  }

  function markdownToHtml(markdown) {
    const source = String(markdown == null ? "" : markdown);
    if (window.marked && typeof window.marked.parse === "function") {
      try {
        return window.marked.parse(source, {
          gfm: true,
          breaks: true,
          pedantic: false,
          headerIds: false,
          mangle: false
        });
      } catch (error) {
        console.warn("Marked 渲染失败，使用安全纯文本回退。", error);
      }
    }

    return source
      .split(/\n{2,}/)
      .map((part) => `<p>${escapeHtml(part).replace(/\n/g, "<br>")}</p>`)
      .join("");
  }

  function createMathNode(formula) {
    const span = document.createElement("span");
    span.className = "math-node";
    span.dataset.mathExpression = formula.expression;

    if (window.katex && typeof window.katex.renderToString === "function") {
      try {
        span.innerHTML = window.katex.renderToString(formula.expression, {
          displayMode: Boolean(formula.displayMode),
          throwOnError: true,
          strict: "ignore",
          trust: false,
          output: "htmlAndMathml"
        });
        return span;
      } catch (error) {
        span.className = "math-error";
        span.textContent = `${formula.displayMode ? "$$" : "$"}${formula.expression}${formula.displayMode ? "$$" : "$"}`;
        span.title = `公式渲染失败：${error.message || "未知错误"}`;
        return span;
      }
    }

    span.className = "math-error";
    span.textContent = `${formula.displayMode ? "$$" : "$"}${formula.expression}${formula.displayMode ? "$$" : "$"}`;
    span.title = "KaTeX 未加载";
    return span;
  }

  function restoreMath(root, formulas) {
    if (!formulas.length) return;
    const formulaMap = new Map(formulas.map((formula) => [formula.token, formula]));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    textNodes.forEach((textNode) => {
      const value = textNode.nodeValue || "";
      const tokens = formulas.filter((formula) => value.includes(formula.token));
      if (!tokens.length) return;

      const fragment = document.createDocumentFragment();
      let remaining = value;
      while (remaining.length) {
        let earliest = null;
        tokens.forEach((formula) => {
          const position = remaining.indexOf(formula.token);
          if (position !== -1 && (!earliest || position < earliest.position)) {
            earliest = { formula, position };
          }
        });
        if (!earliest) {
          fragment.appendChild(document.createTextNode(remaining));
          break;
        }
        if (earliest.position > 0) {
          fragment.appendChild(document.createTextNode(remaining.slice(0, earliest.position)));
        }
        fragment.appendChild(createMathNode(formulaMap.get(earliest.formula.token)));
        remaining = remaining.slice(earliest.position + earliest.formula.token.length);
      }
      textNode.replaceWith(fragment);
    });
  }

  function renderMarkdownFragment(markdown) {
    const extracted = extractMath(markdown);
    const template = sanitizeMarkdownHtml(markdownToHtml(extracted.text));
    restoreMath(template.content, extracted.formulas);
    return template.content;
  }

  function md(markdown) {
    const template = document.createElement("template");
    template.content.appendChild(renderMarkdownFragment(markdown));
    return template.innerHTML;
  }

  function renderInto(element, markdownValue, options) {
    if (!element) return element;
    element.innerHTML = "";
    element.classList.add("rendered");
    element.appendChild(renderMarkdownFragment(markdownValue));
    if (options && options.className) element.classList.add(options.className);
    return element;
  }

  function plainText(markdownValue) {
    const source = String(markdownValue == null ? "" : markdownValue);
    const extracted = extractMath(source);
    let text = extracted.text;
    extracted.formulas.forEach((formula) => {
      text = text.replaceAll(formula.token, ` ${formula.expression} `);
    });
    text = text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/`{1,3}([^`]*)`{1,3}/g, "$1")
      .replace(/[*_~>#|]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return text;
  }

  function stripMarkdownForPreview(text) {
    return text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/`{1,3}([^`]*)`{1,3}/g, "$1")
      .replace(/[*_~>#|]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function truncateMarkdown(markdownValue, limit) {
    const source = String(markdownValue == null ? "" : markdownValue);
    const maxChars = Math.max(1, Number(limit) || 0);
    const budget = Math.max(0, maxChars - 1);
    const extracted = extractMath(source);
    const formulas = new Map(extracted.formulas.map((formula) => [formula.token, formula]));
    let remaining = stripMarkdownForPreview(extracted.text);
    let output = "";
    let used = 0;
    let clipped = false;

    while (remaining.length) {
      let earliest = null;
      formulas.forEach((formula, token) => {
        const position = remaining.indexOf(token);
        if (position !== -1 && (!earliest || position < earliest.position)) {
          earliest = { formula, position, token };
        }
      });

      const plain = earliest ? remaining.slice(0, earliest.position) : remaining;
      const plainChars = Array.from(plain);
      const available = Math.max(0, budget - used);
      if (plainChars.length > available) {
        output += plainChars.slice(0, available).join("");
        used += available;
        clipped = true;
        break;
      }

      output += plain;
      used += plainChars.length;
      if (!earliest) {
        remaining = "";
        break;
      }
      remaining = remaining.slice(earliest.position + earliest.token.length);

      if (used >= budget) {
        clipped = true;
        break;
      }

      // Keep the delimiters and the complete TeX expression together. The
      // feedback panel renders this preview as Markdown again.
      const expression = `${earliest.formula.displayMode ? "$$" : "$"}${earliest.formula.expression}${earliest.formula.displayMode ? "$$" : "$"}`;
      output += expression;
      used += Array.from(expression).length;
    }

    return clipped ? `${output.trimEnd()}…` : output.trim();
  }

  function imageDescription(material, file) {
    const images = material && material.data && material.data.images || [];
    const found = images.find((image) => image.file === file);
    return found && found.desc ? found.desc : "";
  }

  function makeMissingImage(file, description) {
    const wrapper = document.createElement("div");
    wrapper.className = "learning-image";
    const placeholder = document.createElement("div");
    placeholder.className = "image-missing";
    const content = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = "图片暂未载入";
    const detail = document.createElement("small");
    detail.textContent = description || file || "未提供图片说明";
    content.appendChild(title);
    content.appendChild(detail);
    placeholder.appendChild(content);
    wrapper.appendChild(placeholder);
    return wrapper;
  }

  async function loadImage(file) {
    if (!file) return null;
    const cached = imageObjectUrlCache.get(file);
    if (cached) return cached;
    const row = await BioApp.Images.get(file);
    if (!row || !row.blob) return null;
    const url = URL.createObjectURL(row.blob);
    const record = { url, blob: row.blob };
    imageObjectUrlCache.set(file, record);
    return record;
  }

  function renderImage(container, file, material) {
    if (!container) return Promise.resolve();
    const version = (imageLoadVersion.get(container) || 0) + 1;
    imageLoadVersion.set(container, version);
    container.replaceChildren();

    if (!file) {
      container.classList.add("is-hidden");
      return Promise.resolve();
    }

    container.classList.remove("is-hidden");
    const loading = document.createElement("div");
    loading.className = "learning-image image-loading";
    loading.textContent = "正在读取图片…";
    container.appendChild(loading);
    const description = imageDescription(material, file);

    return loadImage(file).then((record) => {
      if (imageLoadVersion.get(container) !== version) return;
      container.replaceChildren();
      if (!record) {
        container.appendChild(makeMissingImage(file, description));
        return;
      }

      const wrapper = document.createElement("figure");
      wrapper.className = "learning-image";
      const image = document.createElement("img");
      image.src = record.url;
      image.alt = description || file;
      image.loading = "lazy";
      wrapper.appendChild(image);
      image.addEventListener("error", () => {
        if (imageLoadVersion.get(container) !== version) return;
        container.replaceChildren(makeMissingImage(file, description));
      }, { once: true });
      if (description) {
        const caption = document.createElement("figcaption");
        caption.textContent = description;
        wrapper.appendChild(caption);
      }
      container.appendChild(wrapper);
    }).catch((error) => {
      if (imageLoadVersion.get(container) !== version) return;
      console.warn("图片读取失败", file, error);
      container.replaceChildren(makeMissingImage(file, description));
    });
  }

  function clearImageCache() {
    imageObjectUrlCache.forEach((record) => URL.revokeObjectURL(record.url));
    imageObjectUrlCache = new Map();
  }

  BioApp.Renderer = {
    md,
    renderInto,
    text: plainText,
    truncate: truncateMarkdown,
    renderImage,
    imageDescription,
    makeMissingImage,
    escapeHtml,
    clearImageCache
  };
})();
