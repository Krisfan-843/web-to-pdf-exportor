importScripts("shared.js");

// 页眉/页脚模板按选项动态拼装；空白一侧必须传占位标签，不能传 ""（会回退到 Chromium 默认页眉页脚）
function buildHeaderFooterTemplates(options) {
  const enabled = Boolean(options.headerFooter);
  const showDate = enabled && Boolean(options.hfDate);
  const showTitle = enabled && Boolean(options.hfTitle);
  const showUrl = enabled && Boolean(options.hfUrl);
  const showPageNum = enabled && Boolean(options.hfPageNum);

  const hasHeader = showDate || showTitle;
  const hasFooter = showUrl || showPageNum;

  // 容器与文字样式：flex + 省略号，防止超长标题/链接换行或挤压页码
  const containerStyle =
    "width:100%;padding:0 10mm;box-sizing:border-box;font-size:8px;line-height:1.2;" +
    "color:#86868b;display:flex;align-items:center;justify-content:space-between;gap:12px;";
  const ellipsisStyle =
    "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto;";
  const fixedStyle = "flex:0 0 auto;white-space:nowrap;";

  let headerParts = "";
  if (showDate) headerParts += `<span class="date" style="${fixedStyle}"></span>`;
  if (showTitle) {
    // 同时显示日期与标题时，标题右对齐
    const align = showDate ? "text-align:right;" : "";
    headerParts += `<span class="title" style="${ellipsisStyle}${align}"></span>`;
  }

  let footerParts = "";
  if (showUrl) footerParts += `<span class="url" style="${ellipsisStyle}"></span>`;
  if (showPageNum) {
    footerParts += `<span style="${fixedStyle}"><span class="pageNumber"></span> / <span class="totalPages"></span></span>`;
  }

  return {
    displayHeaderFooter: hasHeader || hasFooter,
    hasHeader,
    hasFooter,
    headerTemplate: hasHeader
      ? `<div style="${containerStyle}">${headerParts}</div>`
      : "<span></span>",
    footerTemplate: hasFooter
      ? `<div style="${containerStyle}">${footerParts}</div>`
      : "<span></span>"
  };
}

// 智能防截断：仅分页模式注入，导出结束后无条件移除，避免污染原页面
const SMART_BREAK_STYLE_ID = "__w2p_smart_break_style__";
const SMART_BREAK_CSS = `
img, svg, figure, video, canvas, blockquote, pre, tr {
  break-inside: avoid !important;
  page-break-inside: avoid !important;
}
h1, h2, h3, h4, h5, h6 {
  break-after: avoid !important;
  page-break-after: avoid !important;
}
p {
  orphans: 3 !important;
  widows: 3 !important;
}
`;
const SMART_BREAK_INJECT_SCRIPT = `(() => {
  const ID = "${SMART_BREAK_STYLE_ID}";
  let styleEl = document.getElementById(ID);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = ID;
    (document.head || document.documentElement).appendChild(styleEl);
  }
  styleEl.textContent = ${JSON.stringify(SMART_BREAK_CSS)};
  return true;
})()`;
const SMART_BREAK_CLEANUP_SCRIPT = `(() => {
  const styleEl = document.getElementById("${SMART_BREAK_STYLE_ID}");
  if (styleEl) styleEl.remove();
  return true;
})()`;

// 分段滚动根容器或内部主滚动容器，触发懒加载，并恢复原始滚动位置
const PRELOAD_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const rootScroller = document.scrollingElement || document.documentElement;
  let scroller = rootScroller;
  let maxRange = rootScroller.scrollHeight - rootScroller.clientHeight;

  // 根容器不可滚动，或存在可滚动高度更大的内部主滚动容器时，选取内部容器
  for (const el of document.querySelectorAll("*")) {
    if (el.scrollHeight - el.clientHeight <= 50) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowY !== "auto" && cs.overflowY !== "scroll") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < vw * 0.4 || rect.height < vh * 0.4) continue;
    const range = el.scrollHeight - el.clientHeight;
    if (range > 50 && range > maxRange) {
      scroller = el;
      maxRange = range;
    }
  }

  const startTop = scroller.scrollTop;
  const step = Math.max(Math.round((scroller.clientHeight || vh) * 0.8), 200);
  for (let i = 0; i < 80; i++) {
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    if (scroller.scrollTop >= maxTop - 2) break;
    scroller.scrollTop = Math.min(scroller.scrollTop + step, maxTop);
    await sleep(120);
  }
  scroller.scrollTop = startTop;
  await sleep(100);

  // 对未加载完成的懒加载图片主动触发加载
  for (const img of document.querySelectorAll('img[loading="lazy"]')) {
    if (!img.complete) img.loading = "eager";
  }

  const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  await Promise.race([fontsReady, sleep(3000)]);

  const pendingImages = Array.from(document.images).filter((img) => !img.complete);
  await Promise.race([
    Promise.all(pendingImages.map((img) => new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
    }))),
    sleep(4000)
  ]);
  await sleep(100);
  return true;
})()`;

// 第一阶段：归零滚动、解锁内部容器、标记固定/粘性定位元素并测量宽高
const PREPARE_SINGLE_PAGE_SCRIPT = `(() => {
  // 在注入样式/改动 DOM 前锁定原始视口宽度，避免解锁祖先后屏幕外浮层把 scrollWidth 撑大
  const baseWidth = Math.max(window.innerWidth, document.documentElement.clientWidth || 0);
  window.__w2pBaseWidth = baseWidth;

  if (typeof window.__w2pSavedScrollY !== "number") {
    window.__w2pSavedScrollY = window.scrollY || document.documentElement.scrollTop || 0;
  }
  window.scrollTo({ top: 0, left: 0, behavior: "instant" });

  const STYLE_ID = "__w2p_single_page_style__";
  let styleEl = document.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_ID;
    styleEl.textContent = \`
      html, body {
        height: auto !important;
        min-height: 100% !important;
        overflow: visible !important;
        position: relative !important;
      }
      [data-w2p-unlocked="1"], [data-w2p-unlocked-ancestor="1"] {
        height: auto !important;
        max-height: none !important;
        overflow: visible !important;
        contain: none !important;
      }
      [data-w2p-unlocked-pos="1"] {
        bottom: auto !important;
      }
      [data-w2p-fixed="1"] {
        position: absolute !important;
      }
      [data-w2p-sticky="1"] {
        position: relative !important;
      }
    \`;
    document.head.appendChild(styleEl);
  }

  const vh = window.innerHeight;
  const minContainerHeight = vh * 0.35;

  // 冻结 vh 驱动的间距/高度：视口马上会被拉高到 16000px，若不锁定，
  // padding-bottom:30vh / min-height:100vh 会膨胀成数千像素的纯空白尾部。
  // 仅在 window 上不存在时初始化，避免重复 PREPARE 覆盖已保存的原值。
  const savedStyles = Array.isArray(window.__w2pSavedInlineStyles)
    ? window.__w2pSavedInlineStyles
    : (window.__w2pSavedInlineStyles = []);
  const lockProp = (el, prop, value) => {
    savedStyles.push({
      el,
      prop,
      value: el.style.getPropertyValue(prop),
      priority: el.style.getPropertyPriority(prop)
    });
    el.style.setProperty(prop, value, "important");
  };

  for (const el of document.querySelectorAll("*")) {
    if (el === document.documentElement || el === document.body) continue;
    const cs = getComputedStyle(el);

    if (parseFloat(cs.paddingBottom) >= 40) lockProp(el, "padding-bottom", cs.paddingBottom);
    if (parseFloat(cs.paddingTop) >= 40) lockProp(el, "padding-top", cs.paddingTop);
    if (parseFloat(cs.minHeight) >= vh * 0.5) lockProp(el, "min-height", cs.minHeight);

    const hasInnerScroll =
      (cs.overflowY === "auto" || cs.overflowY === "scroll" || cs.overflowY === "hidden") &&
      el.scrollHeight > el.clientHeight + 10 &&
      el.clientHeight >= minContainerHeight;

    if (hasInnerScroll) {
      el.setAttribute("data-w2p-unlocked", "1");
    }

    if (cs.position === "fixed") {
      const rect = el.getBoundingClientRect();
      el.setAttribute("data-w2p-fixed", "1");
      // 识别贴顶且占满屏高的固定侧边栏（如 Canvas 左侧深色导航栏）
      // 同时要求可见且宽度符合侧边栏特征，避免把隐藏全屏上传层/滚动条标记层误判为侧边栏
      const isVisibleFixed =
        cs.display !== "none" && cs.visibility !== "hidden" && parseFloat(cs.opacity) > 0;
      if (
        isVisibleFixed &&
        rect.height >= vh * 0.85 &&
        rect.top <= 10 &&
        rect.width >= 32 &&
        rect.width <= baseWidth * 0.35
      ) {
        el.setAttribute("data-w2p-fixed-sidebar", "1");
      }
    } else if (cs.position === "sticky") {
      el.setAttribute("data-w2p-sticky", "1");
    }
  }

  // 仅解锁主滚动容器的祖先：Notion 外层框架带 overflow:hidden / height:100% / inset 定位，
  // 打印时按一页纸高度裁切，需连同祖先一起放开，否则第 2 页内容丢失。
  // 用独立属性标记祖先，不复用 data-w2p-unlocked，避免把屏幕外浮层也暴露出来撑宽页面。
  let mainScroller = null;
  for (const el of document.querySelectorAll('[data-w2p-unlocked="1"]')) {
    if (!mainScroller || el.scrollHeight > mainScroller.scrollHeight) mainScroller = el;
  }
  if (mainScroller) {
    let cur = mainScroller.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      cur.setAttribute("data-w2p-unlocked-ancestor", "1");
      const pos = getComputedStyle(cur).position;
      if (pos === "absolute" || pos === "fixed") cur.setAttribute("data-w2p-unlocked-pos", "1");
      cur = cur.parentElement;
    }
  }

  const doc = document.documentElement;
  const body = document.body;
  const maxWidth = baseWidth;
  let maxHeight = vh;

  const candidates = [doc, body, ...document.querySelectorAll('[data-w2p-unlocked="1"], main, #application, #wrapper, #main, #content')].filter(Boolean);
  for (const el of candidates) {
    maxHeight = Math.max(maxHeight, el.clientHeight || 0, el.scrollHeight || 0);
  }

  return { width: maxWidth, height: maxHeight, hasUnlockedScroller: Boolean(mainScroller) };
})()`;

// 第二阶段（轻量）：视口撑高后仅测量候选元素宽高，不再遍历全量 DOM
const MEASURE_PAGE_SCRIPT = `(() => {
  const doc = document.documentElement;
  const body = document.body;
  const maxWidth = window.__w2pBaseWidth || window.innerWidth;
  let maxHeight = window.innerHeight;

  const candidates = [doc, body, ...document.querySelectorAll('[data-w2p-unlocked="1"], main, #application, #wrapper, #main, #content')].filter(Boolean);
  for (const el of candidates) {
    maxHeight = Math.max(maxHeight, el.clientHeight || 0, el.scrollHeight || 0);
  }

  // 测量真实可见内容的底部，裁掉文末纯空白 padding（如 Notion 的 padding-bottom:30vh），
  // 防止它把页面推过 190in 上限而误触发 autoSplit 并溢出成空白第 2 页。
  const scrollY = window.scrollY || 0;
  let contentBottom = 0;
  const isVisible = (el) => {
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0";
  };
  // 过滤脱离文档流的悬浮层/角标：标记过的固定元素、fixed/sticky，以及小型 absolute 组件
  // （如 Notion 右下角 ? / AI 按钮），避免它们把 contentBottom 拉到文末空白容器底部。
  const isFloatingOverlay = (el) => {
    let cur = el;
    while (cur && cur !== body && cur !== doc) {
      if (cur.getAttribute && cur.getAttribute("data-w2p-fixed") === "1") return true;
      const cs = getComputedStyle(cur);
      if (cs.position === "fixed" || cs.position === "sticky") return true;
      if (cs.position === "absolute") {
        const r = cur.getBoundingClientRect();
        // 忽略脱离文档流的小型悬浮按钮/角标（如 Notion 右下角 ? / AI 按钮）
        if (r.width <= 200 && r.height <= 200) return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };
  if (body) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !/\\S/.test(node.nodeValue)) continue;
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") continue;
      if (isFloatingOverlay(parent)) continue;
      if (!isVisible(parent)) continue;
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        contentBottom = Math.max(contentBottom, rect.bottom + scrollY);
      }
    }
    const visualSelector = "img, svg, canvas, video, iframe, hr, table, input, textarea, select, button, figure, picture";
    for (const el of body.querySelectorAll(visualSelector)) {
      if (isFloatingOverlay(el)) continue;
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      contentBottom = Math.max(contentBottom, rect.bottom + scrollY);
    }
  }
  const effectiveHeight = contentBottom > 0
    ? Math.min(maxHeight, Math.ceil(contentBottom + 48))
    : maxHeight;
  return { width: maxWidth, height: effectiveHeight, rawHeight: maxHeight, contentBottom: Math.ceil(contentBottom) };
})()`;

// 第二阶段：根据最终页面高度，将全高固定侧边栏拉伸至页面底部
function buildStretchSidebarScript(fullHeight) {
  return `(() => {
    // 没有全高固定侧边栏时不要强行撑高 html/body，否则会在单页末尾多出空白页
    if (!document.querySelector('[data-w2p-fixed-sidebar="1"]')) return false;
    const HEIGHT_STYLE_ID = "__w2p_single_page_height__";
    let styleEl = document.getElementById(HEIGHT_STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = HEIGHT_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = \`
      html, body {
        min-height: ${fullHeight}px !important;
      }
      [data-w2p-fixed-sidebar="1"] {
        height: ${fullHeight}px !important;
        min-height: ${fullHeight}px !important;
        bottom: auto !important;
      }
    \`;
    return true;
  })()`;
}

// 单页未超限时将 html/body 裁切到测量高度，防止 Flex/Grid 主布局容器因底部空白内边距超出纸高
// 而被 Chromium 打印分页引擎整体推到第 2 页（进而被 pageRanges:"1" 截断成空白正文）
function buildSinglePageClipScript(fullHeight) {
  return `(() => {
    const CLIP_STYLE_ID = "__w2p_single_page_clip__";
    let styleEl = document.getElementById(CLIP_STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = CLIP_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = \`
      html, body {
        max-height: ${fullHeight}px !important;
        overflow: hidden !important;
        box-sizing: border-box !important;
      }
    \`;
    return true;
  })()`;
}

// 导出完成后恢复页面原有样式与滚动位置
const CLEANUP_SINGLE_PAGE_SCRIPT = `(() => {
  const s1 = document.getElementById("__w2p_single_page_style__");
  if (s1) s1.remove();
  const s2 = document.getElementById("__w2p_single_page_height__");
  if (s2) s2.remove();
  const s3 = document.getElementById("__w2p_single_page_clip__");
  if (s3) s3.remove();
  document.querySelectorAll("[data-w2p-unlocked]").forEach((el) => el.removeAttribute("data-w2p-unlocked"));
  document.querySelectorAll("[data-w2p-unlocked-ancestor]").forEach((el) => el.removeAttribute("data-w2p-unlocked-ancestor"));
  document.querySelectorAll("[data-w2p-unlocked-pos]").forEach((el) => el.removeAttribute("data-w2p-unlocked-pos"));
  document.querySelectorAll("[data-w2p-fixed]").forEach((el) => el.removeAttribute("data-w2p-fixed"));
  document.querySelectorAll("[data-w2p-fixed-sidebar]").forEach((el) => el.removeAttribute("data-w2p-fixed-sidebar"));
  document.querySelectorAll("[data-w2p-sticky]").forEach((el) => el.removeAttribute("data-w2p-sticky"));
  if (Array.isArray(window.__w2pSavedInlineStyles)) {
    for (const { el, prop, value, priority } of window.__w2pSavedInlineStyles) {
      if (!el) continue;
      if (value) el.style.setProperty(prop, value, priority);
      else el.style.removeProperty(prop);
    }
    delete window.__w2pSavedInlineStyles;
  }
  delete window.__w2pBaseWidth;
  if (typeof window.__w2pSavedScrollY === "number") {
    window.scrollTo({ top: window.__w2pSavedScrollY, left: 0, behavior: "instant" });
    delete window.__w2pSavedScrollY;
  }
  return true;
})()`;

const exportingTabs = new Set();
const downloadBlobUrls = new Map();
let creatingOffscreen = null;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "exportPDF") {
    handleExportPDF(message.tabId, message.tabTitle, message.options)
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "export-pdf") return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;

  if (!tab.url || RESTRICTED_URL.test(tab.url)) {
    flashBadge(tab.id, "!", "#d93025");
    return;
  }

  const { savedForm } = await chrome.storage.sync.get("savedForm").catch(() => ({}));
  try {
    await handleExportPDF(tab.id, tab.title, formToOptions(savedForm));
  } catch (err) {
    flashBadge(tab.id, "!", "#d93025");
    console.warn("[Web to PDF] 快捷键导出失败：", err.message);
  }
});

// ---- 右键菜单 ----
// 串行化所有 setup 调用，避免 onInstalled/onStartup/storage 并发触发时重复创建 ID
let contextMenusSetup = Promise.resolve();

function setupContextMenus(langPref = "auto") {
  contextMenusSetup = contextMenusSetup
    .catch(() => {})
    .then(async () => {
      await chrome.contextMenus.removeAll();
      chrome.contextMenus.create({
        id: "w2p-root",
        title: "Web to PDF",
        contexts: ["page"]
      });
      chrome.contextMenus.create({
        id: "w2p-export-single",
        parentId: "w2p-root",
        title: t("ctxExportSingle", langPref),
        contexts: ["page"]
      });
      chrome.contextMenus.create({
        id: "w2p-export-paginated",
        parentId: "w2p-root",
        title: t("ctxExportPaginated", langPref),
        contexts: ["page"]
      });
    });
  return contextMenusSetup;
}

async function initContextMenusFromStorage() {
  const { savedForm } = await chrome.storage.sync.get("savedForm").catch(() => ({}));
  await setupContextMenus(savedForm?.lang || "auto");
}

chrome.runtime.onInstalled.addListener(initContextMenusFromStorage);
chrome.runtime.onStartup.addListener(initContextMenusFromStorage);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "sync" || !changes.savedForm) return;
  const oldLang = changes.savedForm.oldValue?.lang || "auto";
  const newLang = changes.savedForm.newValue?.lang || "auto";
  if (newLang !== oldLang) {
    setupContextMenus(newLang).catch(() => {});
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = info.menuItemId;
  if (id !== "w2p-export-single" && id !== "w2p-export-paginated") return;
  if (!tab || !tab.id) return;

  if (!tab.url || RESTRICTED_URL.test(tab.url)) {
    flashBadge(tab.id, "!", "#d93025");
    return;
  }

  const { savedForm } = await chrome.storage.sync.get("savedForm").catch(() => ({}));
  // 仅本次导出覆盖单页开关，不改动保存到 storage 的默认值
  const options = formToOptions(savedForm);
  options.singlePage = id === "w2p-export-single";

  try {
    await handleExportPDF(tab.id, tab.title, options);
  } catch (err) {
    flashBadge(tab.id, "!", "#d93025");
    console.warn("[Web to PDF] 右键菜单导出失败：", err.message);
  }
});

async function handleExportPDF(tabId, tabTitle, options) {
  if (exportingTabs.has(tabId)) {
    throw new Error(t("errBusy", options.lang));
  }

  const hf = buildHeaderFooterTemplates(options);
  const debuggee = { tabId };
  let attached = false;
  let singlePagePrepared = false;
  let metricsOverridden = false;
  let smartBreakInjected = false;
  let streamHandle = null;
  let blobUrl = null;
  let autoSplit = false;
  exportingTabs.add(tabId);

  const send = (method, params = {}) =>
    chrome.debugger.sendCommand(debuggee, method, params).catch((err) => {
      console.warn("[Web to PDF] " + method + " 失败：", err.message);
      return null;
    });

  try {
    try {
      await chrome.debugger.attach(debuggee, "1.3");
      attached = true;
    } catch (err) {
      throw new Error(translateAttachError(err.message, options.lang));
    }

    await send("Emulation.setEmulatedMedia", { media: "screen" });

    if (options.preloadLazy) {
      pushProgress(tabId, "preloading");
      await preloadLazyContent(debuggee).catch(() => {});
    }

    let printParams;

    if (options.singlePage) {
      pushProgress(tabId, "preparing");
      singlePagePrepared = true;

      const prepRes = await send("Runtime.evaluate", {
        expression: PREPARE_SINGLE_PAGE_SCRIPT,
        returnByValue: true
      });
      const metrics = prepRes?.result?.value || { width: 1280, height: 1600 };

      // 仅当存在内部滚动容器时才撑高模拟视口；标准整页滚动网页（如 GitHub）
      // 无需 override，直接按原视口测量并打印，避免排版被撑高后错乱。
      if (metrics.hasUnlockedScroller) {
        const emulatedHeight = Math.min(Math.ceil(metrics.height), 16000);
        await send("Emulation.setDeviceMetricsOverride", {
          width: Math.ceil(metrics.width),
          height: emulatedHeight,
          deviceScaleFactor: 1,
          mobile: false
        });
        metricsOverridden = true;
      }

      const measureRes = await send("Runtime.evaluate", {
        expression: MEASURE_PAGE_SCRIPT,
        returnByValue: true
      });
      const finalMetrics = measureRes?.result?.value || metrics;
      const fullHeight = Math.ceil(finalMetrics.height);

      // 将全高固定侧边栏拉伸至与整页同高
      await send("Runtime.evaluate", {
        expression: buildStretchSidebarScript(fullHeight),
        returnByValue: true
      });

      const vMarginTop = hf.hasHeader ? 0.35 : 0;
      const vMarginBottom = hf.hasFooter ? 0.35 : 0;
      // 先定义 bodyInches/usableMax/pagesNeeded，再据此计算每页高度与页数，
      // 使自动分段时内容均分到各页，最后一页不再残留大段空白。
      const bodyInches = fullHeight / 96;
      const usableMax = MAX_SINGLE_PAGE_INCHES - vMarginTop - vMarginBottom;
      // 用不含 0.3 缓冲的真实内容高度判断是否超限，避免临界值被误判为自动分段
      const contentInches = bodyInches + vMarginTop + vMarginBottom;
      autoSplit = contentInches > MAX_SINGLE_PAGE_INCHES;
      const pagesNeeded = autoSplit ? Math.ceil(bodyInches / usableMax) : 1;
      const paperHeight = autoSplit
        ? Math.min(bodyInches / pagesNeeded + vMarginTop + vMarginBottom + 0.3, MAX_SINGLE_PAGE_INCHES)
        : Math.min(contentInches + 0.3, MAX_SINGLE_PAGE_INCHES);

      if (!autoSplit) {
        await send("Runtime.evaluate", {
          expression: buildSinglePageClipScript(fullHeight),
          returnByValue: true
        });
      }

      printParams = {
        landscape: false,
        displayHeaderFooter: hf.displayHeaderFooter,
        printBackground: options.printBackground,
        scale: 1,
        paperWidth: finalMetrics.width / 96,
        paperHeight,
        marginTop: vMarginTop,
        marginBottom: vMarginBottom,
        marginLeft: 0,
        marginRight: 0,
        preferCSSPageSize: false
      };

      // 单页未超限时锁定只打印第 1 页，杜绝 1px 舍入误差导致的多余空白页；
      // 自动分段时按均分后的页数限定页码范围，防止真正的尾部空白页。
      printParams.pageRanges = autoSplit ? `1-${pagesNeeded}` : "1";
    } else {
      const marginTop = hf.hasHeader ? Math.max(options.margin, 0.35) : options.margin;
      const marginBottom = hf.hasFooter ? Math.max(options.margin, 0.35) : options.margin;
      printParams = {
        landscape: options.landscape,
        displayHeaderFooter: hf.displayHeaderFooter,
        printBackground: options.printBackground,
        scale: options.scale,
        paperWidth: options.paperWidth,
        paperHeight: options.paperHeight,
        marginTop,
        marginBottom,
        marginLeft: options.margin,
        marginRight: options.margin,
        preferCSSPageSize: false
      };
    }

    if (hf.displayHeaderFooter) {
      printParams.headerTemplate = hf.headerTemplate;
      printParams.footerTemplate = hf.footerTemplate;
    }

    // 智能防截断只在分页模式生效；注入样式后再调用 Page.printToPDF
    if (!options.singlePage && options.smartPageBreak) {
      await send("Runtime.evaluate", {
        expression: SMART_BREAK_INJECT_SCRIPT,
        returnByValue: true
      });
      smartBreakInjected = true;
    }

    pushProgress(tabId, "rendering");
    const result = await send("Page.printToPDF", {
      ...printParams,
      transferMode: "ReturnAsStream"
    });
    if (!result) {
      throw new Error(t("errNoPdfData", options.lang));
    }

    // 流式读取 Base64 分块，避免一次性拼接超长 data URL
    const chunks = [];
    if (result.stream) {
      streamHandle = result.stream;
      while (true) {
        const chunk = await send("IO.read", { handle: streamHandle, size: 1024 * 1024 });
        // IO.read 异常时 send 返回 null：绝不静默 break，否则会导出损坏/空 PDF
        if (!chunk) {
          throw new Error(t("errNoPdfData", options.lang));
        }
        if (chunk.data) {
          chunks.push({
            data: chunk.data,
            base64Encoded: chunk.base64Encoded !== false
          });
        }
        if (chunk.eof) break;
      }
    } else if (result.data) {
      // 兼容未返回 stream 的情况（保持与 offscreen.js 相同的分块结构）
      chunks.push({
        data: result.data,
        base64Encoded: result.base64Encoded !== false
      });
    }
    if (chunks.length === 0) {
      throw new Error(t("errNoPdfData", options.lang));
    }

    pushProgress(tabId, "saving");
    await ensureOffscreenDocument();
    const response = await chrome.runtime.sendMessage({
      action: "createPdfBlobUrl",
      chunks
    });
    if (!response || !response.success || !response.blobUrl) {
      throw new Error(t("errNoPdfData", options.lang));
    }
    blobUrl = response.blobUrl;

    const safeTitle = (tabTitle || "webpage")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[. ]+$/, "")
      .slice(0, 80);

    const filename = `${safeTitle || "webpage"}.pdf`;
    const downloadId = await chrome.downloads.download({
      url: blobUrl,
      filename: filename,
      saveAs: options.saveAs
    });

    // 下载完成后释放 blobUrl；下载期间由 downloadBlobUrls 持有
    trackDownloadBlobUrl(downloadId, blobUrl);
    blobUrl = null;

    flashBadge(tabId, "✓", "#188038");
    return { filename, autoSplit };
  } finally {
    // 异常情况下也务必释放所有资源，不留脏状态
    if (streamHandle) {
      await send("IO.close", { handle: streamHandle });
      streamHandle = null;
    }
    if (blobUrl) {
      await revokePdfBlobUrl(blobUrl);
      blobUrl = null;
    }
    if (singlePagePrepared) {
      await send("Runtime.evaluate", { expression: CLEANUP_SINGLE_PAGE_SCRIPT, returnByValue: true });
    }
    if (smartBreakInjected) {
      await send("Runtime.evaluate", { expression: SMART_BREAK_CLEANUP_SCRIPT, returnByValue: true });
    }
    if (metricsOverridden) {
      await send("Emulation.clearDeviceMetricsOverride");
    }
    if (attached) {
      try {
        await chrome.debugger.detach(debuggee);
      } catch (_) {}
    }
    exportingTabs.delete(tabId);
  }
}

async function preloadLazyContent(debuggee) {
  await chrome.debugger.sendCommand(debuggee, "Runtime.evaluate", {
    expression: PRELOAD_SCRIPT,
    awaitPromise: true,
    returnByValue: true
  });
}

function pushProgress(tabId, stage) {
  // Popup 未打开（如快捷键导出）时没有接收方，静默忽略
  chrome.runtime.sendMessage({ action: "exportProgress", tabId, stage }).catch(() => {});
}

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"]
  });
  if (existing.length > 0) return;
  if (creatingOffscreen) return creatingOffscreen;

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Decode streamed PDF chunks into a Blob and create a blob URL for download"
    })
    .catch((err) => {
      console.warn("[Web to PDF] 创建 offscreen 文档失败：", err.message);
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  return creatingOffscreen;
}

async function revokePdfBlobUrl(blobUrl) {
  try {
    await chrome.runtime.sendMessage({ action: "revokePdfBlobUrl", blobUrl });
  } catch (_) {}
}

function trackDownloadBlobUrl(downloadId, blobUrl) {
  downloadBlobUrls.set(downloadId, blobUrl);
  // 兜底清理：5 分钟后无论下载状态如何都释放，防止内存泄漏
  setTimeout(() => {
    if (downloadBlobUrls.get(downloadId) === blobUrl) {
      downloadBlobUrls.delete(downloadId);
      revokePdfBlobUrl(blobUrl);
    }
  }, 5 * 60 * 1000);
}

chrome.downloads.onChanged.addListener((delta) => {
  if (typeof delta.id !== "number") return;
  if (!delta.state) return;
  const state = delta.state.current;
  if (state !== "complete" && state !== "interrupted") return;
  const blobUrl = downloadBlobUrls.get(delta.id);
  if (blobUrl) {
    downloadBlobUrls.delete(delta.id);
    if (state === "interrupted") {
      revokePdfBlobUrl(blobUrl);
    } else {
      // 大体积 PDF 落盘收尾时立即释放 blobUrl 在 Windows 下偶发句柄竞争，延迟 1 秒
      setTimeout(() => revokePdfBlobUrl(blobUrl), 1000);
    }
  }
});

function translateAttachError(message = "", lang = "auto") {
  if (/another debugger|already attached/i.test(message)) {
    return t("errDebuggerOccupied", lang);
  }
  if (/cannot (access|attach)/i.test(message)) {
    return t("errPageProtected", lang);
  }
  if (/no tab with given id|no target with given id/i.test(message)) {
    return t("errTabClosed", lang);
  }
  return `${t("errAttachFailed", lang)}${message}`;
}

function flashBadge(tabId, text, color) {
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  }, 4000);
}
