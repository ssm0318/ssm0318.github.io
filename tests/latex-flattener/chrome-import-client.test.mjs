import assert from "node:assert/strict";
import test from "node:test";
import { importOverleafFromChrome } from "../../src/lib/latex-tools/chrome-overleaf-import.mjs";

class FakeWindow extends EventTarget {
  location = { origin: "https://jaewonkim.me" };
  sent = [];
  postMessage(data, origin) {
    assert.equal(origin, this.location.origin);
    this.sent.push(data);
  }
  receive(message, { origin = this.location.origin, source = this, id = this.sent[0].id } = {}) {
    this.dispatchEvent(Object.assign(new Event("message"), {
      source, origin, data: { ...this.sent[0], direction: "response", ...message, id },
    }));
  }
}

const projectId = "0123456789abcdef01234567";
const signature = () => Uint8Array.of(0x50, 0x4b, 3, 4).buffer;

test("Chrome import ignores messages from other windows, origins, and requests, then accepts a ZIP", async () => {
  const win = new FakeWindow();
  const phases = [];
  const result = importOverleafFromChrome(projectId, { win, onProgress: (phase) => phases.push(phase) });
  win.receive({ type: "error" }, { origin: "https://third-party.invalid" });
  win.receive({ type: "error" }, { source: {} });
  win.receive({ type: "error" }, { id: "stale" });
  win.receive({ type: "connected" });
  win.receive({ type: "start" });
  win.receive({ type: "chunk", bytes: signature(), declaredSize: 4 });
  win.receive({ type: "complete" });
  assert.deepEqual([...new Uint8Array(await (await result).arrayBuffer())], [0x50, 0x4b, 3, 4]);
  assert.deepEqual(phases, ["approval", "download", "download"]);
  assert.equal(win.sent.length, 1);
});

test("Chrome import aborts cleanly and cancels the pending extension request", async () => {
  const win = new FakeWindow();
  const controller = new AbortController();
  const result = importOverleafFromChrome(projectId, { win, signal: controller.signal });
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.deepEqual(win.sent.map((item) => item.type), ["request", "cancel"]);
});

test("Chrome import rejects archives exceeding the advertised limits", async () => {
  const win = new FakeWindow();
  const result = importOverleafFromChrome(projectId, { win });
  win.receive({ type: "connected" });
  win.receive({ type: "start" });
  win.receive({ type: "chunk", bytes: signature(), declaredSize: 101 * 1024 * 1024 });
  await assert.rejects(result, /100 MiB/u);
  assert.equal(win.sent.at(-1).type, "cancel");
});

test("Chrome import refuses an incomplete archive", async () => {
  const win = new FakeWindow();
  const result = importOverleafFromChrome(projectId, { win });
  win.receive({ type: "connected" });
  win.receive({ type: "start" });
  win.receive({ type: "chunk", bytes: signature(), declaredSize: 8 });
  win.receive({ type: "complete" });
  await assert.rejects(result, /incomplete/u);
});
