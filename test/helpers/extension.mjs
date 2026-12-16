import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURES = path.join(ROOT, "test", "fixtures");

function walkExecutables(dir, depth, out) {
  if (depth < 0 || !fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkExecutables(full, depth - 1, out);
    } else if (
      entry.isFile() &&
      ["chrome", "chrome.exe", "Google Chrome for Testing", "Chromium"].includes(entry.name)
    ) {
      out.push(full);
    }
  }
}

export function findChrome() {
  if (process.env.CHROME_PATH) {
    if (!fs.existsSync(process.env.CHROME_PATH)) {
      throw new Error(`CHROME_PATH does not exist: ${process.env.CHROME_PATH}`);
    }
    return process.env.CHROME_PATH;
  }

  const cacheCandidates = [];
  walkExecutables(path.join(ROOT, ".cache", "chrome"), 6, cacheCandidates);
  const preferred = [
    ...cacheCandidates.sort().reverse(),
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable"
  ];
  for (const candidate of preferred) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    "No Chrome/Chromium executable found. Run `npm run test:install-browser` " +
      "or set CHROME_PATH to a Chrome for Testing / Chromium binary."
  );
}

export async function launchExtension() {
  const executablePath = findChrome();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "w2p-profile-"));
  // Ubuntu 24.04 (GitHub Actions ubuntu-latest) AppArmor restricts unprivileged
  // user namespaces for newly downloaded Chrome for Testing binaries.
  const ciLinuxArgs =
    process.platform === "linux" && process.env.CI
      ? ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
      : [];
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    userDataDir: profileDir,
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-component-update",
      "--disable-background-networking",
      ...ciLinuxArgs
    ]
  });

  let serviceWorkerTarget = null;
  for (let attempt = 0; attempt < 60 && !serviceWorkerTarget; attempt++) {
    serviceWorkerTarget = browser
      .targets()
      .find((target) => target.type() === "service_worker" && target.url().endsWith("/background.js"));
    if (!serviceWorkerTarget) await sleep(250);
  }
  if (!serviceWorkerTarget) {
    await browser.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
    throw new Error(
      `Extension did not load. Use a Chrome for Testing or Chromium build (got ${executablePath}); ` +
        "branded Chrome may ignore --load-extension."
    );
  }

  return {
    browser,
    worker: await serviceWorkerTarget.worker(),
    executablePath,
    async close() {
      const chromeProcess = browser.process();
      const closing = browser.close().catch(() => {});
      // Branded/extension Chrome builds occasionally keep the main process
      // alive after all targets close (Puppeteer eventually gives up after ~50s).
      // Give graceful shutdown a short window, then make sure the process is gone.
      await Promise.race([closing, sleep(2500)]);
      if (chromeProcess && chromeProcess.exitCode === null && chromeProcess.signalCode === null) {
        chromeProcess.kill("SIGKILL");
      }
      await Promise.race([closing, sleep(2000)]);
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  };
}

export async function startFixtureServer() {
  const sockets = new Set();
  let crossOriginBase = "";
  const createServer = ({ rewriteCrossOrigin = false } = {}) => {
    const server = http.createServer((req, res) => {
      const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
      const file = path.resolve(FIXTURES, "." + pathname);
      if (!file.startsWith(FIXTURES + path.sep) || !fs.existsSync(file)) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const type = ext === ".html"
        ? "text/html; charset=utf-8"
        : ext === ".css"
          ? "text/css; charset=utf-8"
          : "application/octet-stream";
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      if (ext === ".html") {
        let html = fs.readFileSync(file, "utf8");
        if (rewriteCrossOrigin) html = html.replaceAll("__CROSS_ORIGIN__", crossOriginBase);
        res.end(html);
      } else {
        fs.createReadStream(file).pipe(res);
      }
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    return server;
  };
  const crossOriginServer = createServer();
  await new Promise((resolve) => crossOriginServer.listen(0, "127.0.0.1", resolve));
  crossOriginBase = `http://127.0.0.1:${crossOriginServer.address().port}`;
  const primaryServer = createServer({ rewriteCrossOrigin: true });
  await new Promise((resolve) => primaryServer.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${primaryServer.address().port}`,
    crossOriginBaseUrl: crossOriginBase,
    async close() {
      // Chromium keeps fixture connections alive after its last page closes.
      // Destroying sockets avoids Node's server.close() waiting forever on them.
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        [primaryServer, crossOriginServer].map((server) => new Promise((resolve) => server.close(resolve)))
      );
    }
  };
}

export async function openFixture(browser, fixtureServer, fixture, viewport = { width: 1280, height: 800 }) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  await page.goto(`${fixtureServer.baseUrl}/${fixture}`, { waitUntil: "load" });
  await page.bringToFront();
  return page;
}

async function waitForDownloadedFile(downloadDir, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  let stableChecks = 0;
  while (Date.now() < deadline) {
    const files = fs
      .readdirSync(downloadDir)
      .filter((name) => !name.endsWith(".crdownload") && !name.startsWith("."));
    if (files.length > 0) {
      const file = path.join(downloadDir, files[0]);
      const size = fs.statSync(file).size;
      if (size > 0 && size === lastSize) {
        stableChecks++;
        if (stableChecks >= 2) return fs.readFileSync(file);
      } else {
        stableChecks = 0;
      }
      lastSize = size;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for PDF download in ${downloadDir}`);
}

/**
 * Runs the extension's production handleExportPDF entry in the service worker,
 * captures the generated PDF through a temporary download directory, and returns
 * both the worker response and the actual PDF bytes.
 */
export async function exportPdf({ browser, worker, page, form = {}, title = "Fixture Export", timeoutMs = 45000 }) {
  await page.bringToFront();
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "w2p-download-"));
  const cdp = await browser.target().createCDPSession();
  try {
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloadDir,
      eventsEnabled: true
    });
    const response = await worker.evaluate(
      async (exportForm, exportTitle) => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (!tab || !tab.id) return { ok: false, error: "No active tab" };
        try {
          const result = await handleExportPDF(tab.id, exportTitle, formToOptions(exportForm));
          return { ok: true, result };
        } catch (err) {
          return { ok: false, error: String((err && err.message) || err) };
        }
      },
      { lang: "en", saveAs: false, ...form },
      title
    );
    if (!response.ok) return { response, bytes: null };
    const bytes = await waitForDownloadedFile(downloadDir, timeoutMs);
    return { response, bytes };
  } finally {
    await cdp.detach().catch(() => {});
    fs.rmSync(downloadDir, { recursive: true, force: true });
  }
}

/** Attempt an export that is expected to fail; no download should be produced. */
export async function attemptExport({ worker, page, form = {}, title = "Fixture Export" }) {
  await page.bringToFront();
  return worker.evaluate(
    async (exportForm, exportTitle) => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab || !tab.id) return { ok: false, error: "No active tab" };
      try {
        const result = await handleExportPDF(tab.id, exportTitle, formToOptions(exportForm));
        return { ok: true, result };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
    { lang: "en", saveAs: false, ...form },
    title
  );
}

/** Return the extension-side DOM state that must be restored after export. */
export async function pageResidue(page) {
  return page.evaluate(() => {
    const roots = [document];
    for (let index = 0; index < roots.length; index++) {
      for (const el of roots[index].querySelectorAll("*")) {
        if (el.shadowRoot) roots.push(el.shadowRoot);
      }
    }
    return {
      styleIds: roots.flatMap((root) =>
        [...root.querySelectorAll("style[id]")].map((el) => el.id).filter((id) => id.startsWith("__w2p"))
      ),
      dataAttributes: roots.flatMap((root) =>
        [...root.querySelectorAll("*")].flatMap((el) =>
          [...el.attributes]
            .map((attr) => attr.name)
            .filter((name) => name.startsWith("data-w2p-"))
        )
      )
    };
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
