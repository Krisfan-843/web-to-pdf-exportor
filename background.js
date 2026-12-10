importScripts("shared.js");

const HEADER_TEMPLATE =
  '<div style="width:100%;padding:0 10mm;font-size:8px;line-height:1.2;color:#86868b;display:flex;justify-content:space-between;">' +
  '<span class="date"></span>' +
  '<span class="title"></span></div>';

const FOOTER_TEMPLATE =
  '<div style="width:100%;padding:0 10mm;font-size:8px;line-height:1.2;color:#86868b;display:flex;justify-content:space-between;">' +
  '<span class="url"></span>' +
  '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>';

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

// 第二阶段（轻量）：视口撑高后仅测量候选元素宽高，不再遍历全量 DOM
const MEASURE_PAGE_SCRIPT = `(() => {
  const doc = document.documentElement;
  const body = document.body;
  let maxWidth = window.innerWidth;
  let maxHeight = window.innerHeight;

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

async function handleExportPDF(tabId, tabTitle, options) {
  if (exportingTabs.has(tabId)) {
    throw new Error(t("errBusy", options.lang));
  }

  const debuggee = { tabId };
  let attached = false;
  let singlePagePrepared = false;
  let metricsOverridden = false;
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

      const emulatedHeight = Math.min(Math.ceil(metrics.height), 16000);
      await send("Emulation.setDeviceMetricsOverride", {
        width: Math.ceil(metrics.width),
        height: emulatedHeight,
        deviceScaleFactor: 1,
        mobile: false
      });
      metricsOverridden = true;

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

      const vMargin = options.headerFooter ? 0.35 : 0;
      const rawPaperHeight = fullHeight / 96 + vMargin * 2 + 0.3;
      autoSplit = rawPaperHeight > MAX_SINGLE_PAGE_INCHES;

      printParams = {
        landscape: false,
        displayHeaderFooter: options.headerFooter,
        printBackground: options.printBackground,
        scale: 1,
        paperWidth: finalMetrics.width / 96,
        paperHeight: autoSplit ? MAX_SINGLE_PAGE_INCHES : rawPaperHeight,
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
    revokePdfBlobUrl(blobUrl);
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
