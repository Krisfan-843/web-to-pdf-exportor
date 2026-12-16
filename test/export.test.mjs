import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import {
  attemptExport,
  exportPdf,
  launchExtension,
  openFixture,
  pageResidue,
  startFixtureServer
} from "./helpers/extension.mjs";
import { inspectPdf } from "./helpers/pdf.mjs";

let extension;
let browser;
let worker;
let fixtures;

before(async () => {
  extension = await launchExtension();
  browser = extension.browser;
  worker = extension.worker;
  fixtures = await startFixtureServer();
});

after(async () => {
  await fixtures?.close();
  await extension?.close();
});

function normalize(text) {
  return text.replace(/\s+/g, " ").trim();
}

async function exportFixture(fixture, form, { title, viewport } = {}) {
  const page = await openFixture(browser, fixtures, fixture, viewport);
  try {
    const { response, bytes } = await exportPdf({
      browser,
      worker,
      page,
      form,
      title: title || fixture
    });
    assert.equal(response.ok, true, `export failed: ${response.error}`);
    assert.ok(bytes && bytes.length > 1000, "expected a non-empty PDF");
    assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-");
    return { page, bytes, result: response.result, pdf: await inspectPdf(bytes) };
  } catch (error) {
    await page.close();
    throw error;
  }
}

test("single-page hero keeps its full min-height background instead of cropping at the last text", async () => {
  const { page, result, pdf } = await exportFixture(
    "hero.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "Hero Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    assert.ok(
      pdf.pages[0].heightIn >= 11.1,
      `hero page was cropped to ${pdf.pages[0].heightIn.toFixed(2)}in (expected at least 11.1in)`
    );
    assert.match(normalize(pdf.text), /HERO TOP HEADLINE/);
    assert.equal(pdf.hasShading, true, "the CSS gradient background should be painted into the PDF");
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("auto-split never drops unbreakable cards that push Chromium to more pages than estimated", async () => {
  const { page, result, pdf } = await exportFixture(
    "cards.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "Cards Export" }
  );
  try {
    assert.equal(result.autoSplit, true);
    const text = normalize(pdf.text);
    assert.match(text, /CARD ONE/);
    assert.match(text, /CARD TWO/);
    assert.match(
      text,
      /CARD THREE/,
      `CARD THREE is missing; exported ${pdf.pageCount} pages instead of preserving every card`
    );
    assert.ok(pdf.pageCount >= 3, `expected at least 3 pages, got ${pdf.pageCount}`);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("auto-split preserves every unbreakable row of a very long table", async () => {
  const { page, result, pdf } = await exportFixture(
    "table.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "Table Export" }
  );
  try {
    assert.equal(result.autoSplit, true);
    assert.ok(pdf.pageCount >= 3, `expected at least 3 pages, got ${pdf.pageCount}`);
    const text = normalize(pdf.text);
    assert.match(text, /TABLE ROW ONE/);
    assert.match(text, /TABLE ROW TWO/);
    assert.match(text, /TABLE ROW THREE/);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("auto-split preserves every large image below the first Chromium page", async () => {
  const { page, result, pdf } = await exportFixture(
    "large-image.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "Large Image Export" }
  );
  try {
    assert.equal(result.autoSplit, true);
    assert.ok(pdf.pageCount >= 3, `expected at least 3 pages, got ${pdf.pageCount}`);
    const text = normalize(pdf.text);
    assert.match(text, /LARGE IMAGE ONE/);
    assert.match(text, /LARGE IMAGE TWO/);
    assert.match(text, /LARGE IMAGE THREE/);
    // Chromium 会把 SVG 渐变保留成矢量 shading，而不是栅格 Image XObject；
    // 两种形式都证明大图背景确实被写入了 PDF。
    assert.equal(pdf.hasImage || pdf.hasShading, true, "the large SVG images should be painted into the PDF");
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("single-page long article exports one page with searchable start and end", async () => {
  const { page, pdf, result } = await exportFixture(
    "article.html",
    { singlePage: true, preloadLazy: false },
    { title: "Article Single Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /LONG ARTICLE TITLE/);
    assert.match(text, /ARTICLE START/);
    assert.match(text, /Paragraph 36/);
    assert.match(text, /ARTICLE END/);
    assert.ok(pdf.pages[0].heightIn > 15, "long article should keep its full flow height");
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("paginated A4 export writes header/footer text, all article content, and smart-break cleanup", async () => {
  const { page, pdf } = await exportFixture(
    "article.html",
    {
      singlePage: false,
      preloadLazy: false,
      headerFooter: true,
      hfDate: true,
      hfTitle: true,
      hfUrl: true,
      hfPageNum: true,
      paperSize: "A4",
      margin: "0.4",
      scale: "1",
      smartPageBreak: true,
      printBackground: true
    },
    { title: "Article Paginated Export" }
  );
  try {
    assert.ok(pdf.pageCount >= 3, `expected a multi-page article, got ${pdf.pageCount} pages`);
    assert.ok(Math.abs(pdf.pages[0].widthIn - 8.27) < 0.05, `A4 width was ${pdf.pages[0].widthIn}in`);
    assert.ok(Math.abs(pdf.pages[0].heightIn - 11.69) < 0.05, `A4 height was ${pdf.pages[0].heightIn}in`);
    const text = normalize(pdf.text);
    assert.match(text, /LONG ARTICLE TITLE/);
    assert.match(text, /ARTICLE START/);
    assert.match(text, /Paragraph 36/);
    assert.match(text, /ARTICLE END/);
    assert.match(text, /Article Fixture/, "header should contain the page title");
    assert.match(text, /127\.0\.0\.1:\d+/, "footer should contain the page URL");
    assert.match(text, /\b1\s*\/\s*\d+/, "footer should contain page numbers");
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("inner scroller exports its entire content and restores scroll position, styles, and attributes", async () => {
  const { page, pdf } = await exportFixture(
    "scroller.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "Scroller Export" }
  );
  try {
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.pages[0].heightIn >= 24.5, `scroller content height was ${pdf.pages[0].heightIn.toFixed(2)}in`);
    const text = normalize(pdf.text);
    assert.match(text, /SCROLLER TOP/);
    assert.match(text, /SCROLLER MIDDLE/);
    assert.match(text, /SCROLLER BOTTOM/);
    assert.equal(await page.evaluate(() => document.querySelector(".app").scrollTop), 900);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("viewport-unit min-height and padding inside an inner scroller are frozen during print layout", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-scroller.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Scroller Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(
      pdf.pageCount,
      1,
      "a 40vh card growing against the print viewport must not push its footer onto a clipped second page"
    );
    assert.ok(
      pdf.pages[0].heightIn > 21.5 && pdf.pages[0].heightIn < 22.6,
      `vh card/padding inflated the paper to ${pdf.pages[0].heightIn.toFixed(2)}in (expected about 22.19in)`
    );
    const text = normalize(pdf.text);
    assert.match(text, /VH CARD START/);
    assert.match(text, /SCROLLER MIDDLE/);
    assert.match(text, /VH SCROLLER BOTTOM/);
    assert.equal(await page.evaluate(() => document.querySelector(".app").scrollTop), 700);
    assert.equal(
      await page.evaluate(() => document.querySelector(".card").getAttribute("style")),
      null,
      "the inline locks created for vh-based styles must be removed after export"
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("single-page export freezes a 100vh hero so content after the first screen is not clipped", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-height.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Height Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /HERO-100VH/);
    assert.match(text, /MIDDLE-CONTENT/);
    assert.match(text, /FOOTER-END-MARK/, "a 100vh hero must not push the rest of the page out of the export");
    assert.ok(
      pdf.pages[0].heightIn > 33.5 && pdf.pages[0].heightIn < 35.5,
      `vh hero paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
    assert.equal(await page.evaluate(() => document.querySelectorAll("[style]").length), 0);
  } finally {
    await page.close();
  }
});

test("single-page export freezes viewport-unit margins so content after the gap is preserved", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-margin.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Margin Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /TOP-CONTENT/);
    assert.match(text, /GAP/);
    assert.match(text, /MIDDLE-CONTENT/);
    assert.match(text, /FOOTER-END-MARK/, "a 30vh margin must not push the footer out of the measured page");
    assert.ok(
      pdf.pages[0].heightIn > 29 && pdf.pages[0].heightIn < 31.5,
      `vh margin paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("an inner scroller capped by max-height:100vh is still fully unlocked and not height-locked", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-maxheight-panel.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Max Height Panel Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /TOP-CONTENT/);
    assert.match(text, /PANEL-CONTENT/);
    assert.match(text, /FOOTER-END-MARK/);
    assert.ok(
      pdf.pages[0].heightIn > 21.5 && pdf.pages[0].heightIn < 23.5,
      `max-height scroller paper height was ${pdf.pages[0].heightIn.toFixed(2)}in; the panel may be stuck at 100vh`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("viewport-unit padding on the root body is frozen before the print viewport grows", async () => {
  const { page, pdf } = await exportFixture(
    "vh-body-padding.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Body Padding Export" }
  );
  try {
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /BODY-PADDING-CONTENT/);
    assert.match(text, /BODY-PADDING-FOOTER/, "body padding-top:30vh must not push the footer out of the page");
    assert.ok(
      pdf.pages[0].heightIn > 21.5 && pdf.pages[0].heightIn < 23.5,
      `root padding paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
    assert.equal(await page.evaluate(() => document.body.getAttribute("style")), null);
  } finally {
    await page.close();
  }
});

test("a relative top offset in vh is frozen so the trailing element stays in the first page", async () => {
  const { page, pdf } = await exportFixture(
    "vh-offset.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Offset Export" }
  );
  try {
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /TOP-CONTENT/);
    assert.match(text, /MIDDLE-CONTENT/);
    assert.match(text, /OFFSET-END-MARK/, "a relative top:30vh offset must not be recalculated against the paper height");
    assert.ok(
      pdf.pages[0].heightIn > 18.5 && pdf.pages[0].heightIn < 20.5,
      `vh offset paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("a flex gap driven by a vh custom property is detected and frozen", async () => {
  const { page, pdf } = await exportFixture(
    "vh-flex-gap.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Flex Gap Export" }
  );
  try {
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /GAP-TOP/);
    assert.match(text, /GAP-MIDDLE/);
    assert.match(text, /GAP-FOOTER-END/, "a vh gap declared through a custom property must not grow at print time");
    assert.ok(
      pdf.pages[0].heightIn > 22.5 && pdf.pages[0].heightIn < 24.5,
      `vh flex gap paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("single-page export freezes viewport-unit heights declared through adoptedStyleSheets", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-adopted.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Adopted Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /HERO-ADOPTED-100VH/);
    assert.match(text, /MIDDLE-ADOPTED/);
    assert.match(text, /FOOTER-ADOPTED-END/, "vh-based height in an adopted style sheet must be frozen");
    assert.ok(
      pdf.pages[0].heightIn > 33.5 && pdf.pages[0].heightIn < 35.5,
      `adopted style sheet paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.equal(await page.evaluate(() => document.adoptedStyleSheets.length), 1);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("single-page export freezes viewport units from a cross-origin stylesheet", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-cross-origin.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Cross Origin Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /HERO-CROSS-100VH/);
    assert.match(text, /MIDDLE-CROSS/);
    assert.match(text, /FOOTER-CROSS-END/, "vh-based height in a cross-origin style sheet must be frozen");
    assert.ok(
      pdf.pages[0].heightIn > 33.5 && pdf.pages[0].heightIn < 35.5,
      `cross-origin stylesheet paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.equal(
      await page.evaluate(() => {
        try {
          return document.styleSheets[0].cssRules.length;
        } catch (error) {
          return error.name;
        }
      }),
      "SecurityError",
      "the fixture stylesheet must actually be cross-origin and unreadable"
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("single-page export freezes viewport units on ::before pseudo-elements", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-pseudo.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Pseudo Element Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /HERO-PSEUDO-100VH/);
    assert.match(text, /MIDDLE-PSEUDO/);
    assert.match(text, /FOOTER-PSEUDO-END/, "a 100vh pseudo-element must not push the rest of the page out of the export");
    assert.ok(
      pdf.pages[0].heightIn > 33.5 && pdf.pages[0].heightIn < 35.5,
      `pseudo-element stylesheet paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("single-page export freezes viewport units inside an open shadow root", async () => {
  const { page, pdf, result } = await exportFixture(
    "vh-shadow.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "VH Shadow Root Export" }
  );
  try {
    assert.equal(result.autoSplit, false);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /HERO-SHADOW-100VH/);
    assert.match(text, /MIDDLE-SHADOW/);
    assert.match(text, /FOOTER-SHADOW-END/, "vh-based height inside an open shadow root must be frozen");
    assert.ok(
      pdf.pages[0].heightIn > 33.5 && pdf.pages[0].heightIn < 35.5,
      `shadow-root stylesheet paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("cleanup restores original inline longhands when CSS uses viewport-unit shorthands", async () => {
  const originalStyle = "margin-left: 7px; padding-left: 5px";
  const { page } = await exportFixture(
    "inline-style-restore.html",
    { singlePage: true, preloadLazy: false, printBackground: true },
    { title: "Inline Style Restore Export" }
  );
  try {
    const restored = await page.evaluate(() => {
      const box = document.getElementById("box");
      return {
        style: box.getAttribute("style"),
        marginLeft: getComputedStyle(box).marginLeft,
        paddingLeft: getComputedStyle(box).paddingLeft
      };
    });
    assert.deepEqual(restored, {
      style: originalStyle,
      marginLeft: "7px",
      paddingLeft: "5px"
    });
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("lazy image below the fold is loaded before printing and rendered into the PDF", async () => {
  const { page, pdf } = await exportFixture(
    "lazy.html",
    { singlePage: true, preloadLazy: true, printBackground: true },
    { title: "Lazy Export", viewport: { width: 1280, height: 700 } }
  );
  try {
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /LAZY FIXTURE TOP/);
    assert.match(text, /LAZY FIXTURE BOTTOM/);
    assert.equal(pdf.hasImage, true, "the lazy image should be painted into the PDF");
    assert.equal(
      await page.evaluate(() => {
        const image = document.getElementById("lazy-image");
        return image.complete && image.naturalWidth > 0;
      }),
      true
    );
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("fixed and sticky elements keep the page content and the outer scroll position is restored", async () => {
  const page = await openFixture(browser, fixtures, "fixed-sticky.html");
  try {
    await page.evaluate(() => window.scrollTo(0, 600));
    await worker.evaluate(() => {
      const original = chrome.debugger.sendCommand;
      globalThis.__w2pTestOriginalSendCommand = original;
      globalThis.__w2pTestSidebarHeight = 0;
      chrome.debugger.sendCommand = async function probeSidebarSendCommand(debuggee, method, params) {
        if (method === "Page.printToPDF") {
          const probe = await original.call(chrome.debugger, debuggee, "Runtime.evaluate", {
            expression: 'document.querySelector(".sidebar").getBoundingClientRect().height',
            returnByValue: true
          });
          globalThis.__w2pTestSidebarHeight = probe?.result?.value || 0;
        }
        return original.call(chrome.debugger, debuggee, method, params);
      };
    });
    let response;
    let bytes;
    let sidebarHeight;
    try {
      ({ response, bytes } = await exportPdf({
        browser,
        worker,
        page,
        form: { singlePage: true, preloadLazy: false, printBackground: true },
        title: "Fixed Sticky Export"
      }));
    } finally {
      sidebarHeight = await worker.evaluate(() => {
        const height = globalThis.__w2pTestSidebarHeight;
        if (globalThis.__w2pTestOriginalSendCommand) {
          chrome.debugger.sendCommand = globalThis.__w2pTestOriginalSendCommand;
          delete globalThis.__w2pTestOriginalSendCommand;
        }
        delete globalThis.__w2pTestSidebarHeight;
        return height;
      });
    }
    assert.equal(response.ok, true, `export failed: ${response.error}`);
    const pdf = await inspectPdf(bytes);
    assert.equal(pdf.pageCount, 1);
    const text = normalize(pdf.text);
    assert.match(text, /FIXED TOPBAR/);
    assert.match(text, /FIXED SIDEBAR/);
    assert.match(text, /STICKY SECTION/);
    assert.match(text, /FIXED STICKY CONTENT END/);
    assert.ok(pdf.pages[0].heightIn > 18, `fixed/sticky page height was ${pdf.pages[0].heightIn.toFixed(2)}in`);
    assert.ok(
      sidebarHeight > pdf.pages[0].heightIn * 96 - 40,
      `full-height fixed sidebar stopped at ${sidebarHeight}px instead of stretching to the measured page`
    );
    assert.equal(await page.evaluate(() => window.scrollY), 600);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("a finished download removes its persisted session record and releases the Blob URL", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await page.bringToFront();
    await worker.evaluate(() => {
      const original = chrome.downloads.download;
      globalThis.__w2pTestOriginalDownload = original;
      globalThis.__w2pTestDownloads = [];
      chrome.downloads.download = async function patchedDownload(options) {
        const id = await original.call(chrome.downloads, options);
        globalThis.__w2pTestDownloads.push({ id, url: options.url });
        return id;
      };
    });

    let exported;
    let captured;
    try {
      exported = await exportPdf({
        browser,
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Lifecycle Export"
      });
    } finally {
      captured = await worker.evaluate(() => {
        const downloads = globalThis.__w2pTestDownloads || [];
        if (globalThis.__w2pTestOriginalDownload) {
          chrome.downloads.download = globalThis.__w2pTestOriginalDownload;
          delete globalThis.__w2pTestOriginalDownload;
        }
        delete globalThis.__w2pTestDownloads;
        return downloads;
      });
    }
    assert.equal(exported.response.ok, true, `export failed: ${exported.response.error}`);
    assert.equal(captured.length, 1);
    const { id: downloadId, url: blobUrl } = captured[0];
    assert.equal(typeof downloadId, "number");
    assert.match(blobUrl, /^blob:/);

    let state;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      state = await worker.evaluate(
        async (id, url) => {
          const key = `trackedPdfDownload:${id}`;
          const stored = await chrome.storage.session.get(key);
          const tracking = await chrome.runtime.sendMessage({ action: "trackPdfDownload", blobUrl: url });
          const [download] = await chrome.downloads.search({ id });
          return {
            hasRecord: Boolean(stored[key]),
            tracked: tracking?.success === true ? tracking.tracked : null,
            downloadState: download?.state
          };
        },
        downloadId,
        blobUrl
      );
      if (!state.hasRecord && state.tracked === false) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(state.downloadState, "complete");
    assert.equal(state.hasRecord, false, "the session storage record must be removed after download completion");
    assert.equal(state.tracked, false, "the offscreen document must no longer track the Blob URL");
  } finally {
    await page.close();
  }
});

test("a rejected downloads.download call reports an error, revokes the Blob, and cleans the page", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await page.bringToFront();
    await worker.evaluate(() => {
      globalThis.__w2pTestOriginalDownload = chrome.downloads.download;
      chrome.downloads.download = async function rejectedDownload(options) {
        globalThis.__w2pRejectedBlobUrl = options.url;
        throw new Error("simulated download failure");
      };
    });

    let exported;
    let rejectedUrl;
    try {
      exported = await exportPdf({
        browser,
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Rejected Download Export"
      });
    } finally {
      rejectedUrl = await worker.evaluate(() => {
        const url = globalThis.__w2pRejectedBlobUrl;
        if (globalThis.__w2pTestOriginalDownload) {
          chrome.downloads.download = globalThis.__w2pTestOriginalDownload;
          delete globalThis.__w2pTestOriginalDownload;
        }
        delete globalThis.__w2pRejectedBlobUrl;
        return url;
      });
    }
    assert.equal(exported.response.ok, false, "a failed download must not be reported as a successful export");
    assert.match(exported.response.error, /simulated download failure/);
    assert.match(rejectedUrl || "", /^blob:/);
    const tracking = await worker.evaluate(
      (url) => chrome.runtime.sendMessage({ action: "trackPdfDownload", blobUrl: url }),
      rejectedUrl
    );
    assert.equal(tracking.success, true);
    assert.equal(tracking.tracked, false, "the offscreen document must have revoked the failed Blob URL");
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});

test("a tiny download that completes before downloads.download resolves is still released and untracked", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await page.bringToFront();
    await worker.evaluate(() => {
      const original = chrome.downloads.download;
      globalThis.__w2pTestOriginalDownload = original;
      globalThis.__w2pRacedDownloads = [];
      chrome.downloads.download = async function racedDownload(options) {
        const id = await original.call(chrome.downloads, options);
        const deadline = Date.now() + 5000;
        let item;
        while (Date.now() < deadline) {
          [item] = await chrome.downloads.search({ id });
          if (item && (item.state === "complete" || item.state === "interrupted")) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        globalThis.__w2pRacedDownloads.push({ id, url: options.url, state: item?.state });
        return id;
      };
    });

    let exported;
    let captures;
    try {
      exported = await exportPdf({
        browser,
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Early Completion Export"
      });
      // Download.onChanged can release the Blob before the download call above returns.
      await new Promise((resolve) => setTimeout(resolve, 1300));
    } finally {
      captures = await worker.evaluate(() => {
        const downloads = globalThis.__w2pRacedDownloads || [];
        if (globalThis.__w2pTestOriginalDownload) {
          chrome.downloads.download = globalThis.__w2pTestOriginalDownload;
          delete globalThis.__w2pTestOriginalDownload;
        }
        delete globalThis.__w2pRacedDownloads;
        return downloads;
      });
    }
    assert.equal(exported.response.ok, true, `export failed: ${exported.response.error}`);
    assert.equal(captures.length, 1);
    assert.equal(captures[0].state, "complete");

    let state;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      state = await worker.evaluate(
        async (id, url) => {
          const key = `trackedPdfDownload:${id}`;
          const stored = await chrome.storage.session.get(key);
          const tracking = await chrome.runtime.sendMessage({ action: "trackPdfDownload", blobUrl: url });
          return {
            hasRecord: Boolean(stored[key]),
            tracked: tracking?.success === true ? tracking.tracked : null
          };
        },
        captures[0].id,
        captures[0].url
      );
      if (!state.hasRecord && state.tracked === false) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(state.hasRecord, false, "the completed download's session record must be removed");
    assert.equal(state.tracked, false, "the Blob URL must be revoked even when completion races the download call");
  } finally {
    await page.close();
  }
});

test("a second export for the same tab is rejected while the first is still rendering", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await page.bringToFront();
    await worker.evaluate(() => {
      const original = chrome.debugger.sendCommand;
      globalThis.__w2pTestOriginalSendCommand = original;
      globalThis.__w2pPrintGateReached = false;
      globalThis.__w2pPrintGate = new Promise((resolve) => {
        globalThis.__w2pReleasePrint = resolve;
      });
      chrome.debugger.sendCommand = async function gatedSendCommand(debuggee, method, params) {
        if (method === "Page.printToPDF") {
          globalThis.__w2pPrintGateReached = true;
          await globalThis.__w2pPrintGate;
        }
        return original.call(chrome.debugger, debuggee, method, params);
      };
    });

    let firstPromise;
    let first;
    let second;
    try {
      firstPromise = exportPdf({
        browser,
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Concurrent First Export"
      });
      const deadline = Date.now() + 10000;
      let reached = false;
      while (Date.now() < deadline) {
        reached = await worker.evaluate(() => globalThis.__w2pPrintGateReached === true);
        if (reached) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(reached, true, "the first export did not reach Page.printToPDF");
      second = await attemptExport({
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Concurrent Second Export"
      });
      assert.equal(second.ok, false, "the same tab must not accept two overlapping exports");
      assert.match(second.error, /already exporting|export.*progress|正在导出|导出.*进行/i);
    } finally {
      await worker.evaluate(() => {
        globalThis.__w2pReleasePrint?.();
        if (globalThis.__w2pTestOriginalSendCommand) {
          chrome.debugger.sendCommand = globalThis.__w2pTestOriginalSendCommand;
          delete globalThis.__w2pTestOriginalSendCommand;
        }
        delete globalThis.__w2pPrintGateReached;
        delete globalThis.__w2pPrintGate;
        delete globalThis.__w2pReleasePrint;
      });
      first = await firstPromise;
    }
    assert.equal(first.response.ok, true, `first export failed: ${first.response.error}`);
    const firstPdf = await inspectPdf(first.bytes);
    const firstText = normalize(firstPdf.text);
    assert.match(firstText, /ARTICLE START/);
    assert.match(firstText, /ARTICLE END/);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
  } finally {
    await page.close();
  }
});
