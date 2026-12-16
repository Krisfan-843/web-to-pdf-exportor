// Offscreen document：逐块接收后台读取的 PDF 数据并即时解码。
// 后台不再累计整份 Base64，这里也只保留已解码的字节，直到组装成 Blob。
const SESSION_IDLE_MS = 60 * 1000;
const UNTRACKED_BLOB_TTL_MS = 2 * 60 * 1000;
const TRACKED_BLOB_TTL_MS = 24 * 60 * 60 * 1000;

const sessions = new Map();
const blobUrls = new Map();
let sessionSequence = 0;

function decodeBase64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeRawData(data) {
  // CDP 文本传输默认是 Base64；若 base64Encoded=false，低 256 个码点按
  // 原始字节解释，其他 Unicode 文本才按 UTF-8 编码，避免损坏二进制 PDF 流。
  for (let i = 0; i < data.length; i++) {
    if (data.charCodeAt(i) > 255) return new TextEncoder().encode(data);
  }
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    bytes[i] = data.charCodeAt(i);
  }
  return bytes;
}

function clearBlobTimer(blobUrl) {
  const entry = blobUrls.get(blobUrl);
  if (entry) clearTimeout(entry.timer);
}

function revokeBlobNow(blobUrl) {
  clearBlobTimer(blobUrl);
  blobUrls.delete(blobUrl);
  URL.revokeObjectURL(blobUrl);
}

function scheduleBlobExpiry(blobUrl, delayMs, explicitRevoke = false) {
  clearBlobTimer(blobUrl);
  const entry = { explicitRevoke, timer: null };
  entry.timer = setTimeout(() => {
    if (blobUrls.get(blobUrl) !== entry) return;
    blobUrls.delete(blobUrl);
    URL.revokeObjectURL(blobUrl);
  }, delayMs);
  blobUrls.set(blobUrl, entry);
  return true;
}

function expireSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return;
  clearTimeout(session.timer);
  sessions.delete(sessionId);
  session.parts.length = 0;
}

function refreshSession(sessionId, session) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => expireSession(sessionId), SESSION_IDLE_MS);
}

function newSessionId() {
  sessionSequence++;
  return `${Date.now().toString(36)}-${sessionSequence}-${Math.random().toString(36).slice(2, 10)}`;
}

function requireSession(message) {
  const session = sessions.get(message.sessionId);
  if (!session) throw new Error("PDF transfer session expired or not found");
  return session;
}

const handlers = {
  beginPdfBlob() {
    const sessionId = newSessionId();
    const session = { parts: [], timer: null };
    sessions.set(sessionId, session);
    refreshSession(sessionId, session);
    return { sessionId };
  },

  appendPdfBlobChunk(message) {
    const session = requireSession(message);
    if (typeof message.data !== "string") throw new Error("Invalid PDF data chunk");
    const bytes = message.base64Encoded === false
      ? decodeRawData(message.data)
      : decodeBase64ToBytes(message.data);
    if (bytes.length > 0) session.parts.push(bytes);
    refreshSession(message.sessionId, session);
    return {};
  },

  finishPdfBlob(message) {
    const session = requireSession(message);
    clearTimeout(session.timer);
    sessions.delete(message.sessionId);
    if (session.parts.length === 0) {
      session.parts.length = 0;
      throw new Error("No PDF data chunks received");
    }
    const blob = new Blob(session.parts, { type: "application/pdf" });
    session.parts.length = 0;
    const blobUrl = URL.createObjectURL(blob);
    scheduleBlobExpiry(blobUrl, UNTRACKED_BLOB_TTL_MS);
    return { blobUrl };
  },

  abortPdfBlob(message) {
    expireSession(message.sessionId);
    return {};
  },

  trackPdfDownload(message) {
    const blobUrl = message.blobUrl;
    if (typeof blobUrl !== "string" || !blobUrls.has(blobUrl)) {
      return { tracked: false };
    }
    const entry = blobUrls.get(blobUrl);
    // 已经收到下载完成/失败通知时，不让迟到的 track 消息延后回收。
    if (entry.explicitRevoke) return { tracked: false };
    scheduleBlobExpiry(blobUrl, TRACKED_BLOB_TTL_MS);
    return { tracked: true };
  },

  revokePdfBlobUrl(message) {
    const blobUrl = message.blobUrl;
    if (typeof blobUrl !== "string" || !blobUrl) return {};
    const delayMs = Number.isFinite(message.delayMs) ? message.delayMs : 0;
    if (delayMs > 0 && blobUrls.has(blobUrl)) {
      scheduleBlobExpiry(blobUrl, delayMs, true);
    } else {
      revokeBlobNow(blobUrl);
    }
    return {};
  }
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.action !== "string") return;
  if (!Object.prototype.hasOwnProperty.call(handlers, message.action)) return;

  Promise.resolve()
    .then(() => handlers[message.action](message))
    .then((result) => sendResponse({ success: true, ...result }))
    .catch((err) => sendResponse({ success: false, error: err?.message || String(err) }));
  return true;
});

window.addEventListener("pagehide", () => {
  for (const session of sessions.values()) clearTimeout(session.timer);
  sessions.clear();
  for (const blobUrl of blobUrls.keys()) {
    clearBlobTimer(blobUrl);
    URL.revokeObjectURL(blobUrl);
  }
  blobUrls.clear();
});
