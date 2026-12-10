// Offscreen document：把后台流式读取的 Base64 分块解码合并为 Blob，
// 生成 blobUrl 供 chrome.downloads 下载，并在收到通知时释放内存。
const pdfBlobUrls = new Set();

function decodeBase64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "createPdfBlobUrl") {
    try {
      const chunks = Array.isArray(message.chunks) ? message.chunks : [];
      const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const bytes = new Uint8Array(totalLength);
      let offset = 0;
      for (const chunk of chunks) {
        if (!chunk) continue;
        const decoded = decodeBase64ToBytes(chunk);
        bytes.set(decoded, offset);
        offset += decoded.length;
      }
      const blob = new Blob([bytes], { type: "application/pdf" });
      const blobUrl = URL.createObjectURL(blob);
      pdfBlobUrls.add(blobUrl);
      sendResponse({ success: true, blobUrl });
    } catch (err) {
      sendResponse({ success: false, error: err.message });
    }
    return true;
  }

  if (message.action === "revokePdfBlobUrl") {
    const blobUrl = message.blobUrl;
    if (blobUrl && pdfBlobUrls.has(blobUrl)) {
      URL.revokeObjectURL(blobUrl);
      pdfBlobUrls.delete(blobUrl);
    }
    sendResponse({ success: true });
    return true;
  }
});
