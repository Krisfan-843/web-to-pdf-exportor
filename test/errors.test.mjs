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

async function assertDebuggerReleased() {
  // chrome.debugger.getTargets().attached 也会包含 Puppeteer 自己的 CDP 会话，
  // 不能用它判断扩展是否仍占用调试器。尝试重新 attach 才能真正验证已释放。
  const reattach = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    try {
      await chrome.debugger.attach({ tabId: tab.id }, "1.3");
      await chrome.debugger.detach({ tabId: tab.id });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  assert.equal(reattach.ok, true, `debugger must detach after export: ${reattach.error || ""}`);
}

test("a layout preparation exception fails the export instead of silently using fallback dimensions", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await page.evaluate(() => {
      const original = document.querySelectorAll.bind(document);
      let thrown = false;
      document.querySelectorAll = function patchedQuerySelectorAll(...args) {
        if (!thrown) {
          thrown = true;
          document.querySelectorAll = original;
          throw new Error("fixture prepare exploded");
        }
        return original(...args);
      };
    });

    const response = await attemptExport({
      worker,
      page,
      form: { singlePage: true, preloadLazy: false },
      title: "Preparation Failure Export"
    });

    assert.equal(response.ok, false, "export must reject when Runtime.evaluate reports an exception");
    assert.match(response.error, /fixture prepare exploded|layout|prepare/i);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
    await assertDebuggerReleased();
  } finally {
    await page.close();
  }
});

test("a rejected Page.printToPDF command is reported as a failed export and still cleans up", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await worker.evaluate(() => {
      const original = chrome.debugger.sendCommand;
      globalThis.__w2pTestOriginalSendCommand = original;
      chrome.debugger.sendCommand = async function patchedSendCommand(debuggee, method, params) {
        if (method === "Page.printToPDF") {
          throw new Error("fixture print exploded");
        }
        return original.call(chrome.debugger, debuggee, method, params);
      };
    });
    try {
      const response = await attemptExport({
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Print Failure Export"
      });
      assert.equal(response.ok, false, "a CDP protocol failure must not be reported as success");
      assert.match(response.error, /Page\.printToPDF/);
      assert.match(response.error, /fixture print exploded/);
    } finally {
      await worker.evaluate(() => {
        if (globalThis.__w2pTestOriginalSendCommand) {
          chrome.debugger.sendCommand = globalThis.__w2pTestOriginalSendCommand;
          delete globalThis.__w2pTestOriginalSendCommand;
        }
      });
    }
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
    await assertDebuggerReleased();
  } finally {
    await page.close();
  }
});

test("a debugger disconnect during printing triggers cleanup reattachment and error propagation", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await worker.evaluate(() => {
      const original = chrome.debugger.sendCommand;
      globalThis.__w2pTestOriginalSendCommand = original;
      chrome.debugger.sendCommand = async function patchedSendCommand(debuggee, method, params) {
        if (method === "Page.printToPDF") {
          await chrome.debugger.detach(debuggee);
          throw new Error("Debugger is not attached to the tab with id: 999 (fixture disconnect)");
        }
        return original.call(chrome.debugger, debuggee, method, params);
      };
    });
    try {
      const response = await attemptExport({
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Disconnect Cleanup Export"
      });
      assert.equal(response.ok, false);
      assert.match(response.error, /Page\.printToPDF/);
      assert.match(response.error, /fixture disconnect/);
    } finally {
      await worker.evaluate(() => {
        if (globalThis.__w2pTestOriginalSendCommand) {
          chrome.debugger.sendCommand = globalThis.__w2pTestOriginalSendCommand;
          delete globalThis.__w2pTestOriginalSendCommand;
        }
      });
    }
    assert.deepEqual(
      await pageResidue(page),
      { styleIds: [], dataAttributes: [] },
      "cleanup must reattach to the tab after the debugger disconnected mid-export"
    );
    await assertDebuggerReleased();
  } finally {
    await page.close();
  }
});

test("a mid-stream offscreen failure rejects the export and aborts the partial upload session", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await worker.evaluate(() => {
      const original = chrome.runtime.sendMessage;
      globalThis.__w2pTestOriginalSendMessage = original;
      globalThis.__w2pTestLastBlobSession = null;
      chrome.runtime.sendMessage = function patchedSendMessage(message, ...args) {
        if (message?.action === "beginPdfBlob") {
          return original.call(chrome.runtime, message, ...args).then((response) => {
            if (response?.success) globalThis.__w2pTestLastBlobSession = response.sessionId;
            return response;
          });
        }
        if (message?.action === "appendPdfBlobChunk") {
          return Promise.resolve({ success: false, error: "fixture offscreen append exploded" });
        }
        return original.call(chrome.runtime, message, ...args);
      };
    });

    let sessionCheck;
    try {
      const response = await attemptExport({
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Offscreen Failure Export"
      });
      assert.equal(response.ok, false);
      assert.match(response.error, /fixture offscreen append exploded/);
    } finally {
      sessionCheck = await worker.evaluate(async () => {
        const sessionId = globalThis.__w2pTestLastBlobSession;
        const finish = sessionId
          ? await chrome.runtime.sendMessage({ action: "finishPdfBlob", sessionId })
          : { success: false, error: "no session captured" };
        if (globalThis.__w2pTestOriginalSendMessage) {
          chrome.runtime.sendMessage = globalThis.__w2pTestOriginalSendMessage;
          delete globalThis.__w2pTestOriginalSendMessage;
        }
        delete globalThis.__w2pTestLastBlobSession;
        return { success: finish.success, error: finish.error, exporting: exportingTabs.size };
      });
    }
    assert.equal(sessionCheck.success, false, "partial upload must be aborted after the append failure");
    assert.match(sessionCheck.error, /expired or not found/);
    assert.equal(sessionCheck.exporting, 0);
    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
    await assertDebuggerReleased();
  } finally {
    await page.close();
  }
});

test("a cleanup failure is recovered by the next export without locking styles permanently", async () => {
  const page = await openFixture(browser, fixtures, "vh-scroller.html");
  try {
    await worker.evaluate(() => {
      const original = chrome.debugger.sendCommand;
      globalThis.__w2pTestOriginalSendCommand = original;
      globalThis.__w2pTestFailCleanup = true;
      chrome.debugger.sendCommand = async function patchedSendCommand(debuggee, method, params) {
        if (
          globalThis.__w2pTestFailCleanup &&
          method === "Runtime.evaluate" &&
          typeof params?.expression === "string" &&
          params.expression.includes("delete window.__w2pSavedInlineStyles")
        ) {
          throw new Error("fixture cleanup exploded");
        }
        return original.call(chrome.debugger, debuggee, method, params);
      };
    });

    try {
      const first = await exportPdf({
        browser,
        worker,
        page,
        form: { singlePage: true, preloadLazy: false, printBackground: true },
        title: "First Cleanup Failure Export"
      });
      assert.equal(first.response.ok, true, `first export failed: ${first.response.error}`);
      assert.ok(
        (await pageResidue(page)).styleIds.length > 0,
        "the fixture should have prevented the first export's cleanup"
      );
      assert.match(
        await page.evaluate(() => document.querySelector(".card").getAttribute("style") || ""),
        /!important/,
        "the first export should have left its viewport-unit locks in place"
      );

      await worker.evaluate(() => {
        globalThis.__w2pTestFailCleanup = false;
      });
      // Clearing the CDP device-metrics override also resets Puppeteer's emulated viewport.
      await page.setViewport({ width: 1280, height: 800 });
      const second = await exportPdf({
        browser,
        worker,
        page,
        form: { singlePage: true, preloadLazy: false, printBackground: true },
        title: "Second Export After Cleanup Failure"
      });
      assert.equal(second.response.ok, true, `second export failed: ${second.response.error}`);
      const pdf = await inspectPdf(second.bytes);
      assert.equal(pdf.pageCount, 1);
      assert.match(pdf.text, /VH CARD START/);
      assert.match(pdf.text, /SCROLLER MIDDLE/);
      assert.match(pdf.text, /VH SCROLLER BOTTOM/);
      assert.ok(
        pdf.pages[0].heightIn > 21.5 && pdf.pages[0].heightIn < 22.6,
        `recovered export paper height was ${pdf.pages[0].heightIn.toFixed(2)}in`
      );
      assert.equal(
        await page.evaluate(() => document.querySelector(".card").getAttribute("style")),
        null,
        "the second export must not preserve its own locks as if they were the page's original styles"
      );
      assert.equal(await page.evaluate(() => document.querySelector(".app").scrollTop), 700);
      assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
    } finally {
      await worker.evaluate(() => {
        if (globalThis.__w2pTestOriginalSendCommand) {
          chrome.debugger.sendCommand = globalThis.__w2pTestOriginalSendCommand;
          delete globalThis.__w2pTestOriginalSendCommand;
        }
        delete globalThis.__w2pTestFailCleanup;
      });
    }
    await assertDebuggerReleased();
  } finally {
    await page.close();
  }
});

test("a hanging Page.printToPDF command times out, cleans up, and releases the tab lock", async () => {
  const page = await openFixture(browser, fixtures, "article.html");
  try {
    await worker.evaluate(() => {
      globalThis.__w2pTestOriginalSendCommand = chrome.debugger.sendCommand;
      globalThis.__w2pTestOriginalPrintTimeout = globalThis.W2P_TIMEOUTS.printToPDF;
      globalThis.W2P_TIMEOUTS.printToPDF = 200;
      chrome.debugger.sendCommand = function patchedSendCommand(debuggee, method, params) {
        if (method === "Page.printToPDF") {
          return new Promise(() => {});
        }
        return globalThis.__w2pTestOriginalSendCommand.call(chrome.debugger, debuggee, method, params);
      };
    });
    try {
      const response = await attemptExport({
        worker,
        page,
        form: { singlePage: true, preloadLazy: false },
        title: "Hanging Print Timeout Export"
      });
      assert.equal(response.ok, false, "hanging Page.printToPDF must time out and fail");
      assert.match(response.error, /Page\.printToPDF/);
      assert.match(response.error, /timed out/i);
    } finally {
      await worker.evaluate(() => {
        if (globalThis.__w2pTestOriginalSendCommand) {
          chrome.debugger.sendCommand = globalThis.__w2pTestOriginalSendCommand;
          delete globalThis.__w2pTestOriginalSendCommand;
        }
        if (typeof globalThis.__w2pTestOriginalPrintTimeout === "number") {
          globalThis.W2P_TIMEOUTS.printToPDF = globalThis.__w2pTestOriginalPrintTimeout;
          delete globalThis.__w2pTestOriginalPrintTimeout;
        }
      });
    }

    assert.deepEqual(await pageResidue(page), { styleIds: [], dataAttributes: [] });
    await assertDebuggerReleased();
    const lockSize = await worker.evaluate(() => exportingTabs.size);
    assert.equal(lockSize, 0, "tab export lock must be released after a timeout");

    const recovered = await exportPdf({
      browser,
      worker,
      page,
      form: { singlePage: true, preloadLazy: false },
      title: "Post Timeout Recovery Export"
    });
    assert.equal(recovered.response.ok, true, `subsequent export after timeout failed: ${recovered.response.error}`);
  } finally {
    await page.close();
  }
});
