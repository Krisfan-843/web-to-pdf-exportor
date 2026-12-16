import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * Inspect a PDF with PDF.js: page count, page sizes in inches, and all text.
 * PDF points are 1/72 inch.
 */
export async function inspectPdf(bytes) {
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0
  });
  const document = await loadingTask.promise;
  try {
    const pages = [];
    let allText = "";
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      const text = textContent.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ");
      allText += `\n${text}`;
      pages.push({
        number,
        widthIn: viewport.width / 72,
        heightIn: viewport.height / 72,
        text
      });
      page.cleanup();
    }
    const raw = Buffer.from(bytes).toString("latin1");
    return {
      pageCount: document.numPages,
      pages,
      text: allText,
      hasImage: /\/Subtype\s*\/Image\b/.test(raw),
      hasShading: /\/ShadingType\b/.test(raw)
    };
  } finally {
    await document.destroy();
  }
}
