importScripts(
  "shared.js",
  "page-scripts/preload.js",
  "page-scripts/single-page.js",
  "page-scripts/smart-break.js"
);

// 各阶段超时上限（毫秒），挂在 globalThis 便于自动化测试覆写验证
const W2P_TIMEOUTS = Object.assign(globalThis.W2P_TIMEOUTS || {}, {
  preload: 20000,
  evaluate: 15000,
  printToPDF: 90000,
  ioRead: 15000,
  streamTotal: 60000,
  offscreenMessage: 15000
});
globalThis.W2P_TIMEOUTS = W2P_TIMEOUTS;

function withTimeout(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`Operation timed out (${label}, ${timeoutMs}ms)`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timerId);
  });
}

function buildPageCall(fn, ...args) {
  return `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(",")})`;
}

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

// 智能防截断样式常量（由 page-scripts/smart-break.js 注入与清理）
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

const exportingTabs = new Set();
const downloadBlobUrls = new Map();
const DOWNLOAD_TRACK_PREFIX = "trackedPdfDownload:";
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

function requireMetrics(value, lang) {
  const width = Number(value?.width);
  const height = Number(value?.height);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error(t("errExportFailed", lang));
  }
  return { ...value, width, height };
}

function sendOffscreenMessage(message, timeoutMs = W2P_TIMEOUTS.offscreenMessage) {
  return withTimeout(
    chrome.runtime.sendMessage(message),
    timeoutMs,
    `offscreen:${message?.action || "message"}`
  );
}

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
  let blobSessionId = null;
  let blobUrl = null;
  let autoSplit = false;
  exportingTabs.add(tabId);

  // 协议错误必须向上冒泡，不能返回 null 后继续“成功”导出。
  const send = async (method, params = {}, timeoutMs = 0) => {
    try {
      const command = chrome.debugger.sendCommand(debuggee, method, params);
      return await (timeoutMs > 0 ? withTimeout(command, timeoutMs, method) : command);
    } catch (err) {
      throw new Error(`${t("errExportFailed", options.lang)} (${method}): ${err.message}`);
    }
  };

  // Runtime.evaluate 在页面脚本抛错时仍会 resolve，必须显式检查 exceptionDetails。
  const evaluate = async (expression, params = {}, timeoutMs = W2P_TIMEOUTS.evaluate) => {
    const response = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      ...params
    }, timeoutMs);
    if (response?.exceptionDetails) {
      const details = response.exceptionDetails;
      const description =
        details.exception?.description ||
        (typeof details.exception?.value === "string" ? details.exception.value : "") ||
        details.text ||
        "Runtime.evaluate failed";
      const error = new Error(`${t("errExportFailed", options.lang)}: ${String(description).split("\n")[0]}`);
      error.cause = details;
      throw error;
    }
    return response?.result?.value;
  };

  try {
    try {
      await chrome.debugger.attach(debuggee, "1.3");
      attached = true;
    } catch (err) {
      throw new Error(translateAttachError(err.message, options.lang));
    }

    await send("Emulation.setEmulatedMedia", { media: "screen" }, W2P_TIMEOUTS.evaluate);

    if (options.preloadLazy) {
      pushProgress(tabId, "preloading");
      // 预加载是增强项：失败或超时不阻止导出，但不能静默吞掉异常。
      await evaluate(
        buildPageCall(w2pPreloadContent),
        { awaitPromise: true },
        W2P_TIMEOUTS.preload
      ).catch((err) => {
        console.warn("[Web to PDF] 预加载内容失败，继续导出：", err.message);
      });
    }

    let printParams;

    if (options.singlePage) {
      pushProgress(tabId, "preparing");
      singlePagePrepared = true;

      const metrics = requireMetrics(
        await evaluate(buildPageCall(w2pPrepareSinglePage)),
        options.lang
      );

      // 仅当存在内部滚动容器时才撑高模拟视口；标准整页滚动网页（如 GitHub）
      // 无需 override，直接按原视口测量并打印，避免排版被撑高后错乱。
      if (metrics.hasUnlockedScroller) {
        const emulatedHeight = Math.min(Math.ceil(metrics.height), 16000);
        await send("Emulation.setDeviceMetricsOverride", {
          width: Math.ceil(metrics.width),
          height: emulatedHeight,
          deviceScaleFactor: 1,
          mobile: false
        }, W2P_TIMEOUTS.evaluate);
        metricsOverridden = true;
      }

      const finalMetrics = requireMetrics(
        await evaluate(buildPageCall(w2pMeasurePage)),
        options.lang
      );
      const fullHeight = Math.ceil(finalMetrics.height);
      const fullWidth = Math.ceil(finalMetrics.width);

      // 将全高固定侧边栏拉伸至与整页同高
      await evaluate(buildPageCall(w2pStretchSidebar, fullHeight));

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
        await evaluate(buildPageCall(w2pClipSinglePage, fullHeight));
      }

      printParams = {
        landscape: false,
        displayHeaderFooter: hf.displayHeaderFooter,
        printBackground: options.printBackground,
        scale: 1,
        paperWidth: fullWidth / 96,
        paperHeight,
        marginTop: vMarginTop,
        marginBottom: vMarginBottom,
        marginLeft: 0,
        marginRight: 0,
        preferCSSPageSize: false
      };

      // 不再用 pageRanges 按理论页数截断：视口单位、break-inside:avoid 和
      // 舍入都可能让 Chromium 真实分页比预估更多。宁可多出一页，也不能
      // 在 autoSplit 或单页分支里把仍然有内容的页面静默裁掉。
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
      smartBreakInjected = true;
      await evaluate(buildPageCall(w2pInjectSmartBreak, SMART_BREAK_STYLE_ID, SMART_BREAK_CSS));
    }

    pushProgress(tabId, "rendering");
    const result = await send("Page.printToPDF", {
      ...printParams,
      transferMode: "ReturnAsStream"
    }, W2P_TIMEOUTS.printToPDF);
    if (!result) {
      throw new Error(t("errNoPdfData", options.lang));
    }

    // 流式读取分块并立即交给 offscreen 解码，Service Worker 不再累计整份 PDF。
    pushProgress(tabId, "saving");
    await ensureOffscreenDocument();
    const started = await sendOffscreenMessage({ action: "beginPdfBlob" });
    if (!started?.success || !started.sessionId) {
      throw new Error(started?.error || t("errNoPdfData", options.lang));
    }
    blobSessionId = started.sessionId;

    const appendChunk = async (data, base64Encoded) => {
      const appended = await sendOffscreenMessage({
        action: "appendPdfBlobChunk",
        sessionId: blobSessionId,
        data,
        base64Encoded
      });
      if (!appended?.success) {
        throw new Error(appended?.error || t("errNoPdfData", options.lang));
      }
    };

    let chunkCount = 0;
    if (result.stream) {
      streamHandle = result.stream;
      const streamDeadline = Date.now() + W2P_TIMEOUTS.streamTotal;
      while (true) {
        const remainingMs = streamDeadline - Date.now();
        if (remainingMs <= 0) {
          throw new Error(
            `${t("errExportFailed", options.lang)} (IO.read): Operation timed out (streamTotal, ${W2P_TIMEOUTS.streamTotal}ms)`
          );
        }
        const chunkTimeout = Math.min(W2P_TIMEOUTS.ioRead, remainingMs);
        const chunk = await send("IO.read", { handle: streamHandle, size: 1024 * 1024 }, chunkTimeout);
        if (!chunk) {
          throw new Error(t("errNoPdfData", options.lang));
        }
        if (chunk.data) {
          await appendChunk(chunk.data, chunk.base64Encoded !== false);
          chunkCount++;
        }
        if (chunk.eof) break;
      }
    } else if (result.data) {
      // 兼容未返回 stream 的情况；正常 Chrome 始终走 ReturnAsStream。
      await appendChunk(result.data, result.base64Encoded !== false);
      chunkCount++;
    }
    if (chunkCount === 0) {
      throw new Error(t("errNoPdfData", options.lang));
    }

    const finished = await sendOffscreenMessage({
      action: "finishPdfBlob",
      sessionId: blobSessionId
    });
    if (!finished?.success || !finished.blobUrl) {
      throw new Error(finished?.error || t("errNoPdfData", options.lang));
    }
    blobUrl = finished.blobUrl;
    blobSessionId = null;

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
    if (typeof downloadId !== "number") {
      throw new Error(t("errNoPdfData", options.lang));
    }

    // Blob 由 offscreen 文档持有；下载 ID → Blob URL 的映射同时写入
    // storage.session，Service Worker 被回收后仍能由 downloads.onChanged 唤醒清理。
    const trackedUrl = blobUrl;
    blobUrl = null;
    await trackDownloadedBlob(downloadId, trackedUrl);

    flashBadge(tabId, "✓", "#188038");
    return { filename, autoSplit };
  } finally {
    // 清理必须尽力完成：某一步失败不能阻止后续步骤和 detach。
    const recordCleanupFailure = (label, err) => {
      console.warn(`[Web to PDF] 清理失败（${label}）：`, err?.message || err);
    };
    const cleanupResource = async (label, action) => {
      try {
        const response = await action();
        if (response && response.success === false) throw new Error(response.error || "no response");
      } catch (err) {
        recordCleanupFailure(label, err);
      }
    };
    const cleanupPage = async (label, action) => {
      try {
        await action();
      } catch (firstError) {
        // 调试连接若意外断开，页面上的注入样式无法通过旧连接清理。
        // 不依赖 getTargets().attached（Puppeteer/DevTools 也会让它为 true），
        // 直接尝试重新 attach 再重试；失败则退回到原操作再试一次。
        try {
          try {
            await chrome.debugger.attach(debuggee, "1.3");
            attached = true;
          } catch (_) {}
          await action();
        } catch (retryError) {
          recordCleanupFailure(label, retryError?.message ? retryError : firstError);
        }
      }
    };

    if (streamHandle) {
      const handle = streamHandle;
      streamHandle = null;
      await cleanupPage("IO.close", () => send("IO.close", { handle }, W2P_TIMEOUTS.evaluate));
    }
    if (blobSessionId) {
      const sessionId = blobSessionId;
      blobSessionId = null;
      await cleanupResource("abortPdfBlob", () =>
        sendOffscreenMessage({ action: "abortPdfBlob", sessionId })
      );
    }
    if (blobUrl) {
      const revokeUrl = blobUrl;
      blobUrl = null;
      await cleanupResource("revokePdfBlobUrl", () =>
        sendOffscreenMessage({ action: "revokePdfBlobUrl", blobUrl: revokeUrl })
      );
    }
    if (singlePagePrepared) {
      await cleanupPage("single-page cleanup", () =>
        evaluate(buildPageCall(w2pCleanupSinglePage))
      );
    }
    if (smartBreakInjected) {
      await cleanupPage("smart-break cleanup", () =>
        evaluate(buildPageCall(w2pCleanupSmartBreak, SMART_BREAK_STYLE_ID))
      );
    }
    if (metricsOverridden) {
      await cleanupPage("clearDeviceMetricsOverride", () =>
        send("Emulation.clearDeviceMetricsOverride", {}, W2P_TIMEOUTS.evaluate)
      );
    }
    if (attached) {
      try {
        await chrome.debugger.detach(debuggee);
      } catch (err) {
        console.warn("[Web to PDF] 调试器断开失败：", err.message);
      }
    }
    exportingTabs.delete(tabId);
  }
}

function downloadTrackKey(downloadId) {
  return `${DOWNLOAD_TRACK_PREFIX}${downloadId}`;
}

async function trackDownloadedBlob(downloadId, blobUrl) {
  const key = downloadTrackKey(downloadId);
  const record = { blobUrl, createdAt: Date.now() };
  downloadBlobUrls.set(downloadId, record);
  // 把 offscreen 的未接管超时（2 分钟）延长为真实下载的最长保护期；
  // 正常回收仍由 downloads.onChanged 驱动，不依赖这个兜底计时器。
  const tracked = await sendOffscreenMessage({ action: "trackPdfDownload", blobUrl })
    .catch((err) => ({ success: false, error: err.message }));
  if (!tracked?.success) {
    console.warn("[Web to PDF] 延后 Blob 兜底回收时间失败：", tracked?.error || "no response");
  }
  try {
    await chrome.storage.session.set({ [key]: record });
  } catch (err) {
    console.warn("[Web to PDF] 保存下载清理记录失败：", err.message);
  }

  // 极小文件可能在 downloads.download() resolve 前就已完成，onChanged
  // 事件可能早于上面的 set 执行。这里补查实际状态，关闭这个竞态窗口。
  if (downloadBlobUrls.get(downloadId) !== record) {
    await chrome.storage.session.remove(key).catch(() => {});
    return;
  }
  try {
    const [item] = await chrome.downloads.search({ id: downloadId });
    if (!item || item.state === "complete" || item.state === "interrupted") {
      await releaseDownloadBlob(downloadId, item?.state || "interrupted");
    }
  } catch (err) {
    console.warn("[Web to PDF] 查询下载状态失败：", err.message);
  }
}

async function releaseDownloadBlob(downloadId, state) {
  const key = downloadTrackKey(downloadId);
  let record = downloadBlobUrls.get(downloadId);
  downloadBlobUrls.delete(downloadId);
  if (!record) {
    try {
      record = (await chrome.storage.session.get(key))[key];
    } catch (err) {
      console.warn("[Web to PDF] 读取下载清理记录失败：", err.message);
    }
  }
  await chrome.storage.session.remove(key).catch(() => {});
  if (!record?.blobUrl) return;

  // complete 后延迟 1 秒释放，避开 Windows 大文件落盘收尾的句柄竞争。
  // 延迟由 offscreen 文档执行，不依赖 Service Worker 的 setTimeout 存活。
  const response = await sendOffscreenMessage({
    action: "revokePdfBlobUrl",
    blobUrl: record.blobUrl,
    delayMs: state === "complete" ? 1000 : 0
  }).catch((err) => ({ success: false, error: err.message }));
  if (!response?.success) {
    console.warn("[Web to PDF] 释放 PDF Blob 失败：", response?.error || "no response");
  }
}

async function reconcileTrackedDownloads() {
  try {
    const stored = await chrome.storage.session.get(null);
    for (const [key, record] of Object.entries(stored)) {
      if (!key.startsWith(DOWNLOAD_TRACK_PREFIX) || !record?.blobUrl) continue;
      const downloadId = Number(key.slice(DOWNLOAD_TRACK_PREFIX.length));
      if (!Number.isFinite(downloadId)) {
        await chrome.storage.session.remove(key).catch(() => {});
        continue;
      }
      let item;
      try {
        [item] = await chrome.downloads.search({ id: downloadId });
      } catch (_) {
        continue;
      }
      if (!item) {
        // 浏览历史里已不存在这个下载，尝试直接释放遗留的 Blob。
        await chrome.storage.session.remove(key).catch(() => {});
        await sendOffscreenMessage({ action: "revokePdfBlobUrl", blobUrl: record.blobUrl })
          .catch(() => {});
      } else if (item.state === "complete" || item.state === "interrupted") {
        await releaseDownloadBlob(downloadId, item.state);
      }
    }
  } catch (err) {
    console.warn("[Web to PDF] 核对遗留下载清理记录失败：", err.message);
  }
}

chrome.downloads.onChanged.addListener((delta) => {
  if (typeof delta.id !== "number" || !delta.state) return;
  const state = delta.state.current;
  if (state !== "complete" && state !== "interrupted") return;
  void releaseDownloadBlob(delta.id, state);
});

// Service Worker 冷启动时也核对一次，避免极端情况下漏掉下载完成事件。
void reconcileTrackedDownloads();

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

  creatingOffscreen = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["BLOBS"],
        justification: "Decode streamed PDF chunks into a Blob and create a blob URL for download"
      });
    } catch (err) {
      // 并发竞态下可能已由其他调用方创建成功；复查一次，确认仍不存在则向上抛出真实错误
      const after = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"]
      }).catch(() => []);
      if (after.length > 0) return;
      throw err;
    }
  })().finally(() => {
    creatingOffscreen = null;
  });
  return creatingOffscreen;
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
