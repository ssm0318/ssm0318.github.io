import assert from "node:assert/strict";
import test from "node:test";

import { handleRequest } from "../../workers/overleaf-relay/src/index.mjs";

const SITE_ORIGIN = "https://site.test";
const VIEW_URL = "https://www.overleaf.com/read/TOKEN123#HASH456";
const PROJECT_ID = "0123456789abcdef01234567";
const SHARE_TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef";
const SHARE_URL = `https://www.overleaf.com/project/${PROJECT_ID}/share#${SHARE_TOKEN}`;
const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);

const env = Object.freeze({
  ALLOWED_ORIGINS: `${SITE_ORIGIN},http://localhost:4321`,
  MAX_SOURCE_BYTES: "104857600",
});

function requestFor({
  method = "POST",
  origin = SITE_ORIGIN,
  url = VIEW_URL,
  contentType = "application/json",
} = {}) {
  const headers = new Headers();
  if (origin !== null) headers.set("Origin", origin);
  if (contentType) headers.set("Content-Type", contentType);
  return new Request("https://relay.test/import", {
    method,
    headers,
    body: method === "POST" ? JSON.stringify({ url }) : undefined,
  });
}

function tokenPage({ cookie = true, csrf = true, postUrl = "/read/TOKEN123/grant" } = {}) {
  const tags = [
    csrf ? '<meta name="ol-csrfToken" content="csrf-value">' : "",
    `<meta data-type="string" name="ol-postUrl" content="${postUrl}">`,
  ].join("");
  return new Response(`<!doctype html>${tags}`, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...(cookie
        ? { "Set-Cookie": "unrelated=drop-me; Path=/, overleaf_session2=session-value; Path=/; HttpOnly" }
        : {}),
    },
  });
}

function grantResponse({
  grantAnonymousAccess = "readOnly",
  redirect = `/project/${PROJECT_ID}`,
  session = "rotated-session",
} = {}) {
  const response = Response.json({ grantAnonymousAccess, redirect });
  if (session !== null) {
    response.headers.set("Set-Cookie", `overleaf_session2=${session}; Path=/; HttpOnly`);
  }
  return response;
}

function zipResponse({
  bytes = ZIP_BYTES,
  contentType = "application/zip",
  contentLength = String(bytes.byteLength),
} = {}) {
  return new Response(bytes, {
    headers: {
      "Content-Type": contentType,
      ...(contentLength === null ? {} : { "Content-Length": contentLength }),
      "Content-Disposition": 'attachment; filename="private-project-name.zip"',
      "X-Internal-Header": "must-not-leak",
    },
  });
}

function sequenceFetch(responses, calls = []) {
  return async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (!next) throw new Error("unexpected fetch");
    return next;
  };
}

test("answers allowed CORS preflight without contacting Overleaf", async () => {
  let fetched = false;
  const response = await handleRequest(
    requestFor({ method: "OPTIONS", contentType: null }),
    env,
    { fetch: async () => { fetched = true; } },
  );

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), SITE_ORIGIN);
  assert.equal(response.headers.get("Access-Control-Allow-Methods"), "POST, OPTIONS");
  assert.match(response.headers.get("Access-Control-Allow-Headers"), /content-type/i);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(fetched, false);
});

test("rejects disallowed browser origins before parsing or fetching", async () => {
  let fetched = false;
  const response = await handleRequest(
    requestFor({ origin: "https://attacker.test" }),
    env,
    { fetch: async () => { fetched = true; } },
  );

  assert.equal(response.status, 403);
  assert.equal(response.headers.has("Access-Control-Allow-Origin"), false);
  assert.equal(fetched, false);
});

test("rejects methods and non-JSON request bodies", async () => {
  const getResponse = await handleRequest(
    new Request("https://relay.test/import", { headers: { Origin: SITE_ORIGIN } }),
    env,
    { fetch: async () => assert.fail("must not fetch") },
  );
  const textResponse = await handleRequest(
    requestFor({ contentType: "text/plain" }),
    env,
    { fetch: async () => assert.fail("must not fetch") },
  );

  assert.equal(getResponse.status, 405);
  assert.equal(textResponse.status, 415);
});

test("accepts only exact anonymous HTTPS view-link shapes", async (t) => {
  const invalid = [
    "http://www.overleaf.com/read/TOKEN123#HASH456",
    "https://user@www.overleaf.com/read/TOKEN123#HASH456",
    "https://www.overleaf.com:444/read/TOKEN123#HASH456",
    "https://www.overleaf.com.attacker.test/read/TOKEN123#HASH456",
    "https://overleaf.com/read/TOKEN123#HASH456",
    "https://www.overleaf.com/read/TOKEN123",
    "https://www.overleaf.com/project/TOKEN123#HASH456",
    "https://www.overleaf.com/1234567890abc#HASH456",
    "https://www.overleaf.com/read/TOKEN123?download=1#HASH456",
  ];

  for (const url of invalid) {
    await t.test(url.replaceAll(/TOKEN123|HASH456/g, "VALUE"), async () => {
      let fetched = false;
      const response = await handleRequest(requestFor({ url }), env, {
        fetch: async () => { fetched = true; },
      });
      const body = await response.text();
      assert.equal(response.status, 400);
      assert.equal(fetched, false);
      assert.doesNotMatch(body, /attacker\.test|TOKEN123|HASH456|download=1/);
    });
  }
});

test("requires the anonymous session, CSRF token, and exact grant endpoint", async (t) => {
  for (const [name, page] of [
    ["session", tokenPage({ cookie: false })],
    ["csrf", tokenPage({ csrf: false })],
    ["grant endpoint", tokenPage({ postUrl: "https://attacker.test/grant" })],
  ]) {
    await t.test(name, async () => {
      const response = await handleRequest(requestFor(), env, {
        fetch: sequenceFetch([page]),
      });
      assert.equal(response.status, 502);
      assert.doesNotMatch(await response.text(), /attacker\.test|session-value|csrf-value/);
    });
  }
});

test("rejects non-read-only grants and unsafe project redirects", async (t) => {
  for (const [name, grant] of [
    ["write grant", grantResponse({ grantAnonymousAccess: "readWrite" })],
    ["external redirect", grantResponse({ redirect: `https://attacker.test/project/${PROJECT_ID}` })],
    ["wrong route", grantResponse({ redirect: `/user/projects/${PROJECT_ID}` })],
    ["redirect query", grantResponse({ redirect: `/project/${PROJECT_ID}?next=elsewhere` })],
  ]) {
    await t.test(name, async () => {
      const response = await handleRequest(requestFor(), env, {
        fetch: sequenceFetch([tokenPage(), grant]),
      });
      assert.equal(response.status, 502);
      assert.doesNotMatch(await response.text(), /attacker\.test|readWrite|elsewhere/);
    });
  }
});

test("rejects non-ZIP and declared-oversize download responses", async (t) => {
  for (const [name, zip, status] of [
    ["HTML response", zipResponse({ bytes: new TextEncoder().encode("<html>denied</html>"), contentType: "text/html" }), 502],
    ["false ZIP content type", zipResponse({ bytes: new TextEncoder().encode("not a zip") }), 502],
    ["oversize response", zipResponse({ contentLength: "104857601" }), 413],
  ]) {
    await t.test(name, async () => {
      const response = await handleRequest(requestFor(), env, {
        fetch: sequenceFetch([tokenPage(), grantResponse(), zip]),
      });
      assert.equal(response.status, status);
    });
  }
});

test("enforces the source limit when ZIP length is missing or understated", async (t) => {
  const smallEnv = { ...env, MAX_SOURCE_BYTES: "8" };
  const oversizedBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]);

  for (const [name, contentLength] of [
    ["missing length", null],
    ["understated length", "8"],
  ]) {
    await t.test(name, async () => {
      const response = await handleRequest(requestFor(), smallEnv, {
        fetch: sequenceFetch([
          tokenPage(),
          grantResponse(),
          zipResponse({ bytes: oversizedBytes, contentLength }),
        ]),
      });
      assert.equal(response.status, 413);
      assert.equal(JSON.parse(await response.text()).error.code, "source_too_large");
    });
  }
});

test("enforces an exact valid upstream ZIP length throughout the relayed stream", async (t) => {
  function chunkedZipResponse(chunks, contentLength) {
    let index = 0;
    return new Response(new ReadableStream({
      pull(controller) {
        if (index < chunks.length) controller.enqueue(new Uint8Array(chunks[index]));
        else controller.close();
        index += 1;
      },
    }), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(contentLength),
      },
    });
  }

  for (const [name, chunks, contentLength] of [
    ["understated", [[0x50, 0x4b, 0x03, 0x04], [1, 2, 3, 4, 5]], 8],
    ["overstated", [[0x50, 0x4b, 0x03, 0x04], [1, 2, 3, 4]], 9],
  ]) {
    await t.test(name, async () => {
      const response = await handleRequest(requestFor(), env, {
        fetch: sequenceFetch([
          tokenPage(),
          grantResponse(),
          chunkedZipResponse(chunks, contentLength),
        ]),
      });

      assert.equal(response.status, 200);
      await assert.rejects(response.arrayBuffer(), /upstream_failure/u);
    });
  }
});

test("aborts a ZIP stream that crosses the source limit after the response starts", async () => {
  let step = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (step === 0) controller.enqueue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]));
      else if (step === 1) controller.enqueue(new Uint8Array([5]));
      else controller.close();
      step += 1;
    },
  });
  const response = await handleRequest(requestFor(), { ...env, MAX_SOURCE_BYTES: "8" }, {
    fetch: sequenceFetch([
      tokenPage(),
      grantResponse(),
      new Response(body, { headers: { "Content-Type": "application/zip" } }),
    ]),
  });

  assert.equal(response.status, 200);
  await assert.rejects(response.arrayBuffer(), /source_too_large/);
});

test("stops reading an oversized request body before buffering it all", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(4097));
    },
    cancel() {
      cancelled = true;
    },
  });
  const pending = handleRequest(new Request("https://relay.test/import", {
    method: "POST",
    headers: { Origin: SITE_ORIGIN, "Content-Type": "application/json" },
    body,
    duplex: "half",
  }), env, { fetch: async () => assert.fail("must not fetch") });
  const response = await Promise.race([
    pending,
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 200)),
  ]);

  assert.notEqual(response, "timeout");
  assert.equal(response.status, 400);
  assert.equal(JSON.parse(await response.text()).error.code, "invalid_request");
  assert.equal(cancelled, true);
});

test("stops reading oversized upstream metadata without buffering it all", async () => {
  let cancelled = false;
  const pageBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024 + 1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const page = new Response(pageBody, {
    headers: {
      "Content-Type": "text/html",
      "Set-Cookie": "overleaf_session2=session-value; Path=/; HttpOnly",
    },
  });
  const pending = handleRequest(requestFor(), env, {
    fetch: sequenceFetch([page]),
  });
  const response = await Promise.race([
    pending,
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 200)),
  ]);

  assert.notEqual(response, "timeout");
  assert.equal(response.status, 502);
  assert.equal(cancelled, true);
});

test("bounds an unresponsive Overleaf request with an abort signal", async () => {
  let fireDeadline = null;
  let deadlineMilliseconds = null;
  let observedSignal = null;
  const pending = handleRequest(requestFor(), env, {
    clearTimeout() {},
    fetch(_url, options = {}) {
      observedSignal = options.signal ?? null;
      return new Promise((resolve, reject) => {
        if (observedSignal) {
          observedSignal.addEventListener("abort", () => reject(observedSignal.reason), {
            once: true,
          });
        }
      });
    },
    setTimeout(callback, milliseconds) {
      fireDeadline = callback;
      deadlineMilliseconds = milliseconds;
      return "deadline";
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof fireDeadline, "function");
  assert.ok(observedSignal instanceof AbortSignal);
  assert.equal(deadlineMilliseconds, 30_000);
  fireDeadline();

  const response = await pending;
  assert.equal(response.status, 502);
  assert.equal(observedSignal.aborted, true);
  assert.equal(JSON.parse(await response.text()).error.code, "upstream_failure");
});

test("bounds an unresponsive Overleaf request when upstream ignores abort", async () => {
  let fireDeadline = null;
  let observedSignal = null;
  const pending = handleRequest(requestFor(), env, {
    clearTimeout() {},
    fetch(_url, options = {}) {
      observedSignal = options.signal ?? null;
      return new Promise(() => {});
    },
    setTimeout(callback) {
      fireDeadline = callback;
      return "deadline";
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof fireDeadline, "function");
  assert.ok(observedSignal instanceof AbortSignal);
  fireDeadline();

  const response = await Promise.race([
    pending,
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 100)),
  ]);
  assert.notEqual(response, "timeout");
  assert.equal(response.status, 502);
  assert.equal(observedSignal.aborted, true);
  assert.equal(JSON.parse(await response.text()).error.code, "upstream_failure");
});

test("bounds a ZIP body that stops producing bytes", async () => {
  const deadlines = new Map();
  let nextDeadlineId = 0;
  let lastZipSignal = null;
  let fetchCount = 0;
  const stalledZip = new Response(new ReadableStream({
    start() {},
  }), {
    headers: { "Content-Type": "application/zip" },
  });
  const responses = [tokenPage(), grantResponse(), stalledZip];
  const pending = handleRequest(requestFor(), env, {
    clearTimeout(id) {
      deadlines.delete(id);
    },
    fetch(_url, options = {}) {
      fetchCount += 1;
      if (fetchCount === 3) lastZipSignal = options.signal ?? null;
      return Promise.resolve(responses.shift());
    },
    setTimeout(callback, milliseconds) {
      nextDeadlineId += 1;
      deadlines.set(nextDeadlineId, { callback, milliseconds });
      return nextDeadlineId;
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(deadlines.size, 2);
  assert.ok(lastZipSignal instanceof AbortSignal);
  const idleDeadline = [...deadlines.values()].find(({ milliseconds }) => (
    milliseconds === 30_000
  ));
  assert.equal(typeof idleDeadline?.callback, "function");
  idleDeadline.callback();

  const response = await pending;
  assert.equal(response.status, 502);
  assert.equal(lastZipSignal.aborted, true);
  assert.equal(JSON.parse(await response.text()).error.code, "upstream_failure");
});

test("bounds one source even when an upstream ZIP never becomes readable", async () => {
  const deadlines = new Map();
  let nextDeadlineId = 0;
  const stalledZip = new Response(new ReadableStream({ start() {} }), {
    headers: { "Content-Type": "application/zip" },
  });
  const pending = handleRequest(requestFor(), env, {
    clearTimeout(id) {
      deadlines.delete(id);
    },
    fetch: sequenceFetch([tokenPage(), grantResponse(), stalledZip]),
    setTimeout(callback, milliseconds) {
      nextDeadlineId += 1;
      deadlines.set(nextDeadlineId, { callback, milliseconds });
      return nextDeadlineId;
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  const sourceDeadline = [...deadlines.values()].find(({ milliseconds }) => (
    milliseconds === 75_000
  ));
  assert.equal(typeof sourceDeadline?.callback, "function");
  sourceDeadline.callback();

  const response = await pending;
  assert.equal(response.status, 502);
  assert.equal(JSON.parse(await response.text()).error.code, "upstream_failure");
});

test("follows only validated HTTP redirects and cancels redirect bodies", async () => {
  let cancelled = false;
  const deadlines = new Map();
  let nextDeadlineId = 0;
  const redirectBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("redirect"));
    },
    cancel() {
      cancelled = true;
    },
  });
  const calls = [];
  const response = await handleRequest(requestFor(), env, {
    fetch: sequenceFetch([
      new Response(redirectBody, { status: 302, headers: { Location: "/read/TOKEN123/" } }),
      tokenPage(),
      grantResponse(),
      zipResponse(),
    ], calls),
    clearTimeout(id) {
      deadlines.delete(id);
    },
    setTimeout(callback) {
      nextDeadlineId += 1;
      deadlines.set(nextDeadlineId, callback);
      return nextDeadlineId;
    },
  });

  assert.equal(response.status, 200);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].url, "https://www.overleaf.com/read/TOKEN123/");
  assert.equal(cancelled, true);
  await response.body.cancel();
  assert.equal(deadlines.size, 0);
});

test("rejects external HTTP redirect destinations", async () => {
  const response = await handleRequest(requestFor(), env, {
    fetch: sequenceFetch([
      new Response(null, { status: 302, headers: { Location: "https://attacker.test/read/TOKEN123" } }),
    ]),
  });
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /attacker\.test|TOKEN123/);
});

test("performs the current three-request anonymous grant flow and streams only safe headers", async () => {
  const calls = [];
  const response = await handleRequest(requestFor(), env, {
    fetch: sequenceFetch([tokenPage(), grantResponse(), zipResponse()], calls),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), ZIP_BYTES);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://www.overleaf.com/read/TOKEN123");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(calls[1].url, "https://www.overleaf.com/read/TOKEN123/grant");
  assert.equal(calls[1].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    confirmedByUser: false,
    tokenHashPrefix: "#HASH456",
  });
  const grantHeaders = new Headers(calls[1].options.headers);
  assert.equal(grantHeaders.get("Cookie"), "overleaf_session2=session-value");
  assert.equal(grantHeaders.get("X-CSRF-Token"), "csrf-value");
  assert.doesNotMatch(JSON.stringify(calls[1].options), /unrelated=drop-me/);
  assert.equal(calls[2].url, `https://www.overleaf.com/project/${PROJECT_ID}/download/zip`);
  assert.equal(calls[2].options.redirect, "manual");
  assert.equal(new Headers(calls[2].options.headers).get("Cookie"), "overleaf_session2=rotated-session");
  for (const call of calls) assert.equal(call.options.cache, "no-store");

  assert.equal(response.headers.get("Access-Control-Allow-Origin"), SITE_ORIGIN);
  assert.match(response.headers.get("Access-Control-Expose-Headers"), /\bContent-Length\b/u);
  assert.match(response.headers.get("Access-Control-Expose-Headers"), /\bX-Source-Size\b/u);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Content-Type"), "application/zip");
  assert.equal(response.headers.get("Content-Length"), String(ZIP_BYTES.byteLength));
  assert.equal(response.headers.get("X-Source-Size"), String(ZIP_BYTES.byteLength));
  assert.match(response.headers.get("Content-Disposition"), /^attachment; filename="[a-z0-9-]+\.zip"$/);
  assert.equal(response.headers.has("X-Internal-Header"), false);
});

test("a modern share link validates as a guest and downloads only the same project's source", async () => {
  const calls = [];
  const guest = Response.json({ valid: true, redirect: true }, {
    headers: { "Set-Cookie": "overleaf_session2=guest-session; Path=/; HttpOnly" },
  });
  const request = requestFor({ url: SHARE_URL });
  request.headers.set("Cookie", "overleaf_session2=client-cookie");
  const landing = tokenPage({ postUrl: "https://outside.test/invalid" });
  const result = await handleRequest(request, env, {
    fetch: sequenceFetch([landing, guest, zipResponse()], calls),
  });
  assert.equal(result.status, 200);
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), ZIP_BYTES);
  const base = "https://www.overleaf.com/project/0123456789abcdef01234567";
  assert.deepEqual(calls.map(({ url, options }) => [url, options.method]), [
    [base + "/share", "GET"],
    [base + "/share/validate", "POST"],
    [base + "/download/zip", "GET"],
  ]);
  assert.deepEqual(JSON.parse(calls[1].options.body), { token: SHARE_TOKEN });
  assert.equal(new Headers(calls[1].options.headers).get("Cookie"), "overleaf_session2=session-value");
  assert.equal(new Headers(calls[2].options.headers).get("Cookie"), "overleaf_session2=guest-session");
  for (const call of calls) {
    assert.equal(call.options.cache, "no-store");
    assert.equal(call.options.redirect, "manual");
    assert.doesNotMatch(JSON.stringify(call.options), /client-cookie/u);
  }
});

test("modern share validation refuses to accept invitations or follow an unrelated project", async (t) => {
  for (const [name, validation, status, code] of [
    ["invalid share token", { valid: false, redirect: true }, 403, "guest_access_unavailable"],
    ["explicit acceptance needed", { valid: true }, 403, "guest_access_unavailable"],
    ["login route", { valid: true, redirect: "/login" }, 403, "guest_access_unavailable"],
    ["different project", { valid: true, redirect: "/project/ffffffffffffffffffffffff" }, 502, "upstream_failure"],
    ["third-party redirect", { valid: true, redirect: "https://outside.test/project/0123456789abcdef01234567" }, 502, "upstream_failure"],
  ]) {
    await t.test(name, async () => {
      const calls = [];
      const result = await handleRequest(requestFor({ url: SHARE_URL }), env, {
        fetch: sequenceFetch([tokenPage(), Response.json(validation)], calls),
      });
      assert.equal(result.status, status);
      assert.equal(calls.length, 2);
      const reply = await result.text();
      assert.equal(JSON.parse(reply).error.code, code);
      assert.ok(!reply.includes(SHARE_TOKEN));
      assert.doesNotMatch(reply, /outside\.test|session-value/u);
    });
  }
});

test("does not invent browser-visible size metadata when upstream length is missing", async () => {
  const response = await handleRequest(requestFor(), env, {
    fetch: sequenceFetch([
      tokenPage(),
      grantResponse(),
      zipResponse({ contentLength: null }),
    ]),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), ZIP_BYTES);
  assert.equal(response.headers.has("Content-Length"), false);
  assert.equal(response.headers.has("X-Source-Size"), false);
});

test("redacts submitted values and upstream exception text from failures", async () => {
  const response = await handleRequest(requestFor(), env, {
    fetch: async () => { throw new Error(`network failure for ${VIEW_URL} with session-value`); },
  });
  const body = await response.text();

  assert.equal(response.status, 502);
  assert.doesNotMatch(body, /TOKEN123|HASH456|session-value|network failure/);
  const parsed = JSON.parse(body);
  assert.equal(parsed.error.code, "upstream_failure");
  assert.match(parsed.error.requestId, /^[0-9a-f-]{20,}$/i);
});
