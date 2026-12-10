importScripts("shared.js");

const HEADER_TEMPLATE =
  '<div style="width:100%;padding:0 10mm;font-size:8px;line-height:1.2;color:#86868b;display:flex;justify-content:space-between;">' +
  '<span class="date"></span>' +
  '<span class="title"></span></div>';

const FOOTER_TEMPLATE =
  '<div style="width:100%;padding:0 10mm;font-size:8px;line-height:1.2;color:#86868b;display:flex;justify-content:space-between;">' +
  '<span class="url"></span>' +
  '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>';

const PRELOAD_SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const scroller = document.scrollingElement || document.documentElement;
  const startY = window.scrollY || scroller.scrollTop || 0;
  const step = Math.max(Math.round(window.innerHeight * 0.8), 200);

  for (let i = 0; i < 60; i++) {
    const maxY = scroller.scrollHeight - window.innerHeight;
    if (window.scrollY >= maxY - 2) break;
    window.scrollBy({ top: step, left: 0, behavior: "instant" });
    await sleep(120);
  }
  window.scrollTo({ top: startY, left: 0, behavior: "instant" });
  await sleep(100);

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
      [data-w2p-unlocked="1"] {
        height: auto !important;
        max-height: none !important;
        overflow: visible !important;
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

  for (const el of document.querySelectorAll("*")) {
    if (el === document.documentElement || el === document.body) continue;
    const cs = getComputedStyle(el);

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
      if (rect.height >= vh * 0.85 && rect.top <= 10) {
        el.setAttribute("data-w2p-fixed-sidebar", "1");
      }
    } else if (cs.position === "sticky") {
      el.setAttribute("data-w2p-sticky", "1");
    }
  }

  const doc = document.documentElement;
  const body = document.body;
  let maxWidth = window.innerWidth;
  let maxHeight = vh;

  const candidates = [doc, body, ...document.querySelectorAll('[data-w2p-unlocked="1"], main, #application, #wrapper, #main, #content')].filter(Boolean);
  for (const el of candidates) {
    maxWidth = Math.max(maxWidth, el.clientWidth || 0, el.scrollWidth || 0);
    maxHeight = Math.max(maxHeight, el.clientHeight || 0, el.scrollHeight || 0);
  }

  return { width: maxWidth, height: maxHeight };
})()`;

// 第二阶段：根据最终页面高度，将全高固定侧边栏拉伸至页面底部
function buildStretchSidebarScript(fullHeight) {
  return `(() => {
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

// 导出完成后恢复页面原有样式与滚动位置
const CLEANUP_SINGLE_PAGE_SCRIPT = `(() => {
  const s1 = document.getElementById("__w2p_single_page_style__");
  if (s1) s1.remove();
  const s2 = document.getElementById("__w2p_single_page_height__");
  if (s2) s2.remove();
  document.querySelectorAll("[data-w2p-unlocked]").forEach((el) => el.removeAttribute("data-w2p-unlocked"));
  document.querySelectorAll("[data-w2p-fixed]").forEach((el) => el.removeAttribute("data-w2p-fixed"));
  document.querySelectorAll("[data-w2p-fixed-sidebar]").forEach((el) => el.removeAttribute("data-w2p-fixed-sidebar"));
  document.querySelectorAll("[data-w2p-sticky]").forEach((el) => el.removeAttribute("data-w2p-sticky"));
  if (typeof window.__w2pSavedScrollY === "number") {
    window.scrollTo({ top: window.__w2pSavedScrollY, left: 0, behavior: "instant" });
    delete window.__w2pSavedScrollY;
  }
  return true;
})()`;

const exportingTabs = new Set();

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

async function handleExportPDF(tabId, tabTitle, options) {
  if (exportingTabs.has(tabId)) {
    throw new Error(t("errBusy", options.lang));
  }

  const debuggee = { tabId };
  let attached = false;
  exportingTabs.add(tabId);

  try {
    try {
      await chrome.debugger.attach(debuggee, "1.3");
      attached = true;
    } catch (err) {
      throw new Error(translateAttachError(err.message, options.lang));
    }

    await chrome.debugger.sendCommand(debuggee, "Emulation.setEmulatedMedia", {
      media: "screen"
    });

    if (options.preloadLazy) {
      await preloadLazyContent(debuggee).catch(() => {});
    }

    let printParams;

    if (options.singlePage) {
      const prepRes = await chrome.debugger.sendCommand(debuggee, "Runtime.evaluate", {
        expression: PREPARE_SINGLE_PAGE_SCRIPT,
        returnByValue: true
      });
      const metrics = prepRes?.result?.value || { width: 1280, height: 1600 };

      const emulatedHeight = Math.min(Math.ceil(metrics.height), 16000);
      await chrome.debugger.sendCommand(debuggee, "Emulation.setDeviceMetricsOverride", {
        width: Math.ceil(metrics.width),
        height: emulatedHeight,
        deviceScaleFactor: 1,
        mobile: false
      });

      const finalRes = await chrome.debugger.sendCommand(debuggee, "Runtime.evaluate", {
        expression: PREPARE_SINGLE_PAGE_SCRIPT,
        returnByValue: true
      });
      const finalMetrics = finalRes?.result?.value || metrics;
      const fullHeight = Math.ceil(finalMetrics.height);

      // 将全高固定侧边栏拉伸至与整页同高
      await chrome.debugger.sendCommand(debuggee, "Runtime.evaluate", {
        expression: buildStretchSidebarScript(fullHeight),
        returnByValue: true
      });

      const vMargin = options.headerFooter ? 0.35 : 0;

      printParams = {
        landscape: false,
        displayHeaderFooter: options.headerFooter,
        printBackground: options.printBackground,
        scale: 1,
        paperWidth: finalMetrics.width / 96,
        paperHeight: fullHeight / 96 + vMargin * 2 + 0.3,
        marginTop: vMargin,
        marginBottom: vMargin,
        marginLeft: 0,
        marginRight: 0,
        preferCSSPageSize: false
      };
    } else {
      const margin = options.headerFooter ? Math.max(options.margin, 0.35) : options.margin;
      printParams = {
        landscape: options.landscape,
        displayHeaderFooter: options.headerFooter,
        printBackground: options.printBackground,
        scale: options.scale,
        paperWidth: options.paperWidth,
        paperHeight: options.paperHeight,
        marginTop: margin,
        marginBottom: margin,
        marginLeft: margin,
        marginRight: margin,
        preferCSSPageSize: false
      };
    }

    if (options.headerFooter) {
      printParams.headerTemplate = HEADER_TEMPLATE;
      printParams.footerTemplate = FOOTER_TEMPLATE;
    }

    const result = await chrome.debugger.sendCommand(debuggee, "Page.printToPDF", printParams);
    if (!result || !result.data) {
      throw new Error(t("errNoPdfData", options.lang));
    }

    const safeTitle = (tabTitle || "webpage")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[. ]+$/, "")
      .slice(0, 80);

    const filename = `${safeTitle || "webpage"}.pdf`;
    const dataUrl = `data:application/pdf;base64,${result.data}`;

    const downloadId = await chrome.downloads.download({
      url: dataUrl,
      filename: filename,
      saveAs: options.saveAs
    });

    flashBadge(tabId, "✓", "#188038");
    return { downloadId, filename };
  } finally {
    exportingTabs.delete(tabId);
    if (attached) {
      if (options.singlePage) {
        await chrome.debugger.sendCommand(debuggee, "Runtime.evaluate", {
          expression: CLEANUP_SINGLE_PAGE_SCRIPT,
          returnByValue: true
        }).catch(() => {});
        await chrome.debugger.sendCommand(debuggee, "Emulation.clearDeviceMetricsOverride").catch(() => {});
      }
      try {
        await chrome.debugger.detach(debuggee);
      } catch (_) {}
    }
  }
}

async function preloadLazyContent(debuggee) {
  await chrome.debugger.sendCommand(debuggee, "Runtime.evaluate", {
    expression: PRELOAD_SCRIPT,
    awaitPromise: true,
    returnByValue: true
  });
}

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
