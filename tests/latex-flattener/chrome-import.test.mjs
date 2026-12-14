import assert from "node:assert/strict";
import test from "node:test";
import * as loader from "../../src/lib/latex-tools/source-loader.mjs";

const id = "0123456789abcdef01234567";
const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 5, 6, 7, 8]);

test("private-import requests carry a project ID, not the invitation token", () => {
  assert.equal(loader.overleafBrowserProjectId?.(
    "https://www.overleaf.com/project/0123456789abcdef01234567/share#fictionalShare123",
  ), id);
  assert.equal(loader.overleafBrowserProjectId?.(
    "https://www.overleaf.com.evil.test/project/0123456789abcdef01234567",
  ), null);
  assert.equal(loader.overleafBrowserProjectId?.(
    "https://www.overleaf.com/1234567890exampletoken#fictionalHash",
  ), null);
});

test("the helper retrieves only the project ZIP with the browser's authorized session", async () => {
  const { readOverleafZip } = await import("../../extensions/overleaf-import/download.mjs");
  const chunks = [];
  await readOverleafZip(id, {
    sendChunk: (chunk) => chunks.push(...chunk),
    async fetchImpl(url, options) {
      assert.equal(url, "https://www.overleaf.com/project/0123456789abcdef01234567/download/zip");
      assert.equal(options.credentials, "include");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      assert.equal(options.method, "GET");
      assert.equal(options.headers?.Cookie, undefined);
      return new Response(zip, { headers: { "Content-Type": "application/zip" } });
    },
  });
  assert.deepEqual(chunks, [...zip]);
});

test("the helper rejects invalid URLs and login pages instead of forwarding their content", async () => {
  const { readOverleafZip } = await import("../../extensions/overleaf-import/download.mjs");
  await assert.rejects(readOverleafZip("https://attacker.example/", {
    fetchImpl: () => assert.fail("unsafe target was fetched"),
    sendChunk: () => assert.fail("unsafe response was forwarded"),
  }), /invalid_project/u);
  await assert.rejects(readOverleafZip(id, {
    fetchImpl: async () => new Response("<html>Sign in</html>", {
      headers: { "Content-Type": "text/html" },
    }),
    sendChunk: () => assert.fail("login page was forwarded"),
  }), /overleaf_access/u);
});

test("the helper rejects over-limit archives and does not forward bytes after the limit", async () => {
  const { readOverleafZip } = await import("../../extensions/overleaf-import/download.mjs");
  for (const headers of [
    { "Content-Length": "8", "Content-Type": "application/zip" },
    { "Content-Type": "application/zip" },
  ]) {
    await assert.rejects(readOverleafZip(id, {
      maximum: 7,
      fetchImpl: async () => new Response(zip, { headers }),
      sendChunk: () => assert.fail("over-limit response was forwarded"),
    }), /source_too_large/u);
  }
});
