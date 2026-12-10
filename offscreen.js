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
      // 不要按 Base64 字符串长度预分配 Uint8Array：那会比实际解码字节多约 1/3，
      // 导致 Blob 尾部出现大量 0x00 并损坏 PDF 结构。直接收集每个解码后的分块。
      const parts = [];
      for (const chunk of chunks) {
        if (!chunk) continue;
        const data = typeof chunk === "string" ? chunk : chunk.data;
        if (!data) continue;
        if (typeof chunk === "object" && chunk.base64Encoded === false) {
          parts.push(new TextEncoder().encode(data));
        } else {
          parts.push(decodeBase64ToBytes(data));
        }
      }
      if (parts.length === 0) {
        throw new Error("No PDF data chunks received");
      }
      const blob = new Blob(parts, { type: "application/pdf" });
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
