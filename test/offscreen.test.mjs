import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../offscreen.js", import.meta.url), "utf8");
const MINUTE = 60 * 1000;
const TRACKED_TTL = 24 * 60 * MINUTE;

function createHarness() {
  let now = 0;
  let nextTimer = 1;
  let nextUrl = 1;
  const timers = new Map();
  const blobs = new Map();
  const pagehideHandlers = [];
  const messageListeners = [];

  function setTimeoutFake(fn, delay = 0) {
    const id = nextTimer++;
    timers.set(id, { at: now + Math.max(0, Number(delay) || 0), fn });
    return id;
  }

  function clearTimeoutFake(id) {
    timers.delete(id);
  }

  function advance(ms) {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) break;
      const [id, timer] = due;
      timers.delete(id);
      now = timer.at;
      timer.fn();
    }
    now = target;
  }

  const context = {
    atob,
    Blob,
    TextEncoder,
    Uint8Array,
    Promise,
    Math,
    Date,
    Number,
    Object,
    String,
    Error,
    console,
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
    URL: {
      createObjectURL(blob) {
        const url = `blob:fixture-${nextUrl++}`;
        blobs.set(url, blob);
        return url;
      },
      revokeObjectURL(url) {
        blobs.delete(url);
      }
    },
    window: {
      addEventListener(type, handler) {
        if (type === "pagehide") pagehideHandlers.push(handler);
      }
    },
    chrome: {
      runtime: {
        onMessage: {
          addListener(handler) {
            messageListeners.push(handler);
          }
        }
      }
    }
  };

  vm.createContext(context);
  vm.runInContext(source, context, { filename: "offscreen.js" });

  async function send(message) {
    return new Promise((resolve, reject) => {
      let responded = false;
      let result;
      try {
        result = messageListeners[0](message, {}, (response) => {
          responded = true;
          resolve(response);
        });
      } catch (error) {
        reject(error);
        return;
      }
      if (result !== true && !responded) resolve(undefined);
    });
  }

  return {
    send,
    blobs,
    timers,
    advance,
    pagehide() {
      for (const handler of pagehideHandlers) handler();
    }
  };
}

async function beginAndFinish(h, chunks) {
  const begun = await h.send({ action: "beginPdfBlob" });
  assert.equal(begun.success, true);
  for (const chunk of chunks) {
    const appended = await h.send({ action: "appendPdfBlobChunk", sessionId: begun.sessionId, ...chunk });
    assert.equal(appended.success, true, appended.error);
  }
  const finished = await h.send({ action: "finishPdfBlob", sessionId: begun.sessionId });
  assert.equal(finished.success, true, finished.error);
  return { sessionId: begun.sessionId, blobUrl: finished.blobUrl };
}

test("offscreen reassembles multi-chunk base64 and raw binary data without string accumulation", async () => {
  const h = createHarness();
  const bytes = Uint8Array.from({ length: 2048 }, (_, index) => (index * 37 + 11) % 256);
  const base64 = Buffer.from(bytes).toString("base64");
  const first = base64.slice(0, 1004);
  const second = base64.slice(1004, 2008);
  // Third chunk is deliberately sent as raw binary bytes (base64Encoded=false).
  const rawString = Buffer.from(bytes.subarray(1506)).toString("latin1");
  const { blobUrl } = await beginAndFinish(h, [
    { data: first, base64Encoded: true },
    { data: second, base64Encoded: true },
    { data: rawString, base64Encoded: false }
  ]);

  const blob = h.blobs.get(blobUrl);
  assert.ok(blob, "a Blob URL should be created");
  assert.equal(blob.type, "application/pdf");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
});

test("unknown, expired, aborted, and empty transfer sessions fail and can be cleaned up", async () => {
  const h = createHarness();
  const unknown = await h.send({ action: "appendPdfBlobChunk", sessionId: "missing", data: "" });
  assert.equal(unknown.success, false);
  assert.match(unknown.error, /expired or not found/);

  const first = await h.send({ action: "beginPdfBlob" });
  h.advance(MINUTE - 1);
  assert.equal((await h.send({ action: "appendPdfBlobChunk", sessionId: first.sessionId, data: "AA==" })).success, true);
  h.advance(MINUTE - 1);
  const fresh = await h.send({ action: "finishPdfBlob", sessionId: first.sessionId });
  assert.equal(fresh.success, true);

  const second = await h.send({ action: "beginPdfBlob" });
  h.advance(MINUTE);
  const expired = await h.send({ action: "appendPdfBlobChunk", sessionId: second.sessionId, data: "AA==" });
  assert.equal(expired.success, false);
  assert.match(expired.error, /expired or not found/);

  const third = await h.send({ action: "beginPdfBlob" });
  assert.equal((await h.send({ action: "abortPdfBlob", sessionId: third.sessionId })).success, true);
  assert.equal((await h.send({ action: "finishPdfBlob", sessionId: third.sessionId })).success, false);

  const empty = await h.send({ action: "beginPdfBlob" });
  const noData = await h.send({ action: "finishPdfBlob", sessionId: empty.sessionId });
  assert.equal(noData.success, false);
  assert.match(noData.error, /No PDF data chunks/);
  const invalid = await h.send({ action: "appendPdfBlobChunk", sessionId: "missing", data: 123 });
  assert.equal(invalid.success, false);
  const unknownAction = await h.send({ action: "notARealAction" });
  assert.equal(unknownAction, undefined);
});

test("an upload that never finishes is garbage-collected after the orphan TTL", async () => {
  const h = createHarness();
  const { blobUrl } = await beginAndFinish(h, [{ data: "AA==" }]);
  assert.equal(h.blobs.has(blobUrl), true);
  h.advance(2 * MINUTE - 1);
  assert.equal(h.blobs.has(blobUrl), true, "URL must remain valid for the whole safety window");
  h.advance(1);
  assert.equal(h.blobs.has(blobUrl), false);
  const lateTrack = await h.send({ action: "trackPdfDownload", blobUrl });
  assert.equal(lateTrack.success, true);
  assert.equal(lateTrack.tracked, false);
});

test("a tracked download keeps its URL for 24h, and a delayed revocation cannot be extended by a late track", async () => {
  const h = createHarness();
  const { blobUrl } = await beginAndFinish(h, [{ data: "AA==" }]);
  h.advance(MINUTE);
  const firstTrack = await h.send({ action: "trackPdfDownload", blobUrl });
  assert.equal(firstTrack.success, true);
  assert.equal(firstTrack.tracked, true);
  h.advance(TRACKED_TTL - 1);
  assert.equal(h.blobs.has(blobUrl), true);
  h.advance(1);
  assert.equal(h.blobs.has(blobUrl), false);

  const second = await beginAndFinish(h, [{ data: "AA==" }]);
  await h.send({ action: "trackPdfDownload", blobUrl: second.blobUrl });
  assert.equal((await h.send({ action: "revokePdfBlobUrl", blobUrl: second.blobUrl, delayMs: 1000 })).success, true);
  assert.equal(h.blobs.has(second.blobUrl), true);
  h.advance(999);
  assert.equal(h.blobs.has(second.blobUrl), true, "the Windows handle-race delay must be honored");
  const lateTrack = await h.send({ action: "trackPdfDownload", blobUrl: second.blobUrl });
  assert.equal(lateTrack.success, true);
  assert.equal(lateTrack.tracked, false);
  h.advance(1);
  assert.equal(h.blobs.has(second.blobUrl), false);
  h.advance(TRACKED_TTL);
  assert.equal(h.blobs.has(second.blobUrl), false);
});

test("pagehide clears all timers, unfinished sessions, and outstanding Blob URLs", async () => {
  const h = createHarness();
  const pending = await h.send({ action: "beginPdfBlob" });
  assert.equal(
    (await h.send({ action: "appendPdfBlobChunk", sessionId: pending.sessionId, data: "AA==" })).success,
    true
  );
  const { blobUrl } = await beginAndFinish(h, [{ data: "AA==" }]);
  const tracked = await h.send({ action: "trackPdfDownload", blobUrl });
  assert.equal(tracked.tracked, true);
  h.pagehide();
  assert.equal(h.blobs.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal((await h.send({ action: "appendPdfBlobChunk", sessionId: pending.sessionId, data: "AA==" })).success, false);
});
