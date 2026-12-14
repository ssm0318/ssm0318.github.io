import assert from "node:assert/strict";
import test from "node:test";

import { LIMITS } from "../../src/lib/latex-flattener/constants.mjs";
import {
  assertZipBlob,
  classifyOverleafLink,
  loadOverleafSource,
  normalizePublicOverleafViewUrl,
  openOverleafSourceResponse,
} from "../../src/lib/latex-tools/source-loader.mjs";
import { attachOverleafZipGuide } from "../../src/lib/latex-tools/overleaf-zip-guide.mjs";

const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
const PUBLIC_LINK = "https://www.overleaf.com/read/TOKEN123#HASH12";
const GUEST_LINK = "https://www.overleaf.com/project/0123456789abcdef01234567/share#0123456789abcdef0123456789abcdef0123456789abcdef";

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("hex");
}

function zipResponse(name = "project.zip", configuredRoot = "") {
  return new Response(ZIP_BYTES, {
    headers: {
      "Content-Disposition": `attachment; filename="${name}"`,
      "Content-Length": String(ZIP_BYTES.byteLength),
      "Content-Type": "application/zip",
      "X-Source-Size": String(ZIP_BYTES.byteLength),
      "X-Project-Root": configuredRoot,
    },
  });
}

function responseWithBlob(blob, headers = {}) {
  return {
    ok: true,
    headers: new Headers({ "Content-Type": "application/zip", ...headers }),
    async blob() {
      return blob;
    },
  };
}

function deferred() {
  let reject;
  let resolve;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

test("posts a public link without credentials and returns bounded ZIP metadata", async () => {
  const metadata = [];
  const result = await loadOverleafSource({
    relayUrl: "https://relay.example.test",
    value: PUBLIC_LINK,
    onMetadata(value) {
      metadata.push(value);
    },
    fetchImpl: async (url, options) => {
      const expectedBody = JSON.stringify({ url: PUBLIC_LINK });
      assert.equal(url, "https://relay.example.test");
      assert.equal(options.method, "POST");
      assert.deepEqual(options.headers, {
        Accept: "application/zip",
        "Content-Type": "application/json",
        "X-Amz-Content-Sha256": await sha256Hex(expectedBody),
      });
      assert.equal(options.body, expectedBody);
      assert.equal(options.credentials, "omit");
      assert.equal(options.cache, "no-store");
      assert.equal(options.referrerPolicy, "no-referrer");
      return zipResponse("revised.zip", "main.tex");
    },
  });

  assert.ok(result.blob instanceof Blob);
  assert.equal(result.name, "revised.zip");
  assert.equal(result.configuredRoot, "main.tex");
  assert.equal(result.inputType, "Public Overleaf view link");
  assert.equal(result.declaredSize, ZIP_BYTES.byteLength);
  assert.deepEqual(metadata, [{ declaredSize: ZIP_BYTES.byteLength }]);
  assert.equal(result.name.length <= 120, true);
  assert.equal(result.configuredRoot.length <= 512, true);
});

test("opens a validated public-link ZIP stream without buffering its body", async () => {
  const metadata = [];
  const response = zipResponse("streamed.zip", "main.tex");
  const source = await openOverleafSourceResponse({
    relayUrl: "https://relay.example.test",
    value: PUBLIC_LINK,
    onMetadata(value) {
      metadata.push(value);
    },
    fetchImpl: async () => response,
  });

  assert.equal(source.response, response);
  assert.equal(response.bodyUsed, false);
  assert.equal(source.name, "streamed.zip");
  assert.equal(source.configuredRoot, "main.tex");
  assert.equal(source.declaredSize, ZIP_BYTES.byteLength);
  assert.deepEqual(metadata, [{ declaredSize: ZIP_BYTES.byteLength }]);

  const reader = source.response.body.getReader();
  const { done, value } = await reader.read();
  assert.equal(done, false);
  assert.deepEqual(value, ZIP_BYTES);
  await reader.cancel();
});

test("surfaces missing relay size as null before reading without substituting the blob size", async () => {
  const order = [];
  const result = await loadOverleafSource({
    relayUrl: "https://relay.example.test",
    value: PUBLIC_LINK,
    onMetadata(metadata) {
      order.push(["metadata", metadata.declaredSize]);
    },
    fetchImpl: async () => responseWithBlob(new Blob([ZIP_BYTES]), {
      "Content-Disposition": 'attachment; filename="project.zip"',
    }),
  });

  order.push(["complete", result.blob.size]);
  assert.deepEqual(order, [
    ["metadata", null],
    ["complete", ZIP_BYTES.byteLength],
  ]);
  assert.equal(result.declaredSize, null);
});

test("cancels the relay body when metadata reservation is rejected", async () => {
  let cancelled = false;
  const reservationError = new Error("size reservation denied");
  const response = new Response(new ReadableStream({
    cancel() {
      cancelled = true;
    },
  }), {
    headers: {
      "Content-Length": String(ZIP_BYTES.byteLength),
      "Content-Type": "application/zip",
      "X-Source-Size": String(ZIP_BYTES.byteLength),
    },
  });

  await assert.rejects(
    loadOverleafSource({
      relayUrl: "https://relay.example.test",
      value: PUBLIC_LINK,
      onMetadata() {
        throw reservationError;
      },
      fetchImpl: async () => response,
    }),
    (error) => error === reservationError,
  );
  assert.equal(cancelled, true);
  assert.equal(response.bodyUsed, true);
});

test("rejects unsupported public link URLs before making a relay request", async () => {
  assert.equal(normalizePublicOverleafViewUrl(PUBLIC_LINK), PUBLIC_LINK);
  for (const value of [
    "https://www.overleaf.com/project/TOKEN123#HASH12",
    "https://evil.test/read/TOKEN123#HASH12",
    "http://www.overleaf.com/read/TOKEN123#HASH12",
    "https://www.overleaf.com/read/TOKEN123",
    "https://www.overleaf.com/read/TOKEN123?download=1#HASH12",
  ]) {
    assert.equal(normalizePublicOverleafViewUrl(value), null);
  }

  let requests = 0;
  await assert.rejects(
    loadOverleafSource({
      relayUrl: "https://relay.example.test",
      value: "https://www.overleaf.com/project/TOKEN123#HASH12",
      fetchImpl: async () => {
        requests += 1;
        return zipResponse();
      },
    }),
    /Paste a public Overleaf view link/u,
  );
  assert.equal(requests, 0);
});

test("imports a newer share link through the guest relay without browser credentials", async () => {
  assert.equal(normalizePublicOverleafViewUrl(GUEST_LINK), GUEST_LINK);
  const result = await loadOverleafSource({
    relayUrl: "https://relay.example.test",
    value: GUEST_LINK.replace("www.overleaf.com", "overleaf.com"),
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://relay.example.test");
      assert.equal(options.credentials, "omit");
      assert.deepEqual(JSON.parse(options.body), { url: GUEST_LINK });
      return zipResponse();
    },
  });
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), ZIP_BYTES);
});

test("keeps the ZIP fallback for older edit links and editor URLs without a share token", async () => {
  const links = [
    "https://www.overleaf.com/project/0123456789abcdef01234567",
    "https://www.overleaf.com/1234567890exampletoken#fixtureHash",
  ];
  for (const value of links) {
    assert.deepEqual(classifyOverleafLink(value), { kind: "browser", url: value });
    let requests = 0;
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value,
        fetchImpl: async () => {
          requests += 1;
          return zipResponse();
        },
      }),
      (error) => /Download as source/u.test(error.message) && !error.message.includes(value),
    );
    assert.equal(requests, 0);
  }
});

test("normalizes the bare Overleaf host but never offers to open unrelated URLs", () => {
  assert.equal(normalizePublicOverleafViewUrl("https://overleaf.com/read/TOKEN123#HASH12"), PUBLIC_LINK);
  for (const value of [
    "https://www.overleaf.com.evil.test/project/0123456789abcdef01234567/share#fixtureToken123",
    "https://evil.test@www.overleaf.com/project/0123456789abcdef01234567/share#fixtureToken123",
    "https://www.overleaf.com/project/0123456789abcdef01234567/share",
    "https://www.overleaf.com/project/0123456789abcdef01234567/share?next=elsewhere#fixtureToken123",
    "http://overleaf.com/project/0123456789abcdef01234567",
  ]) assert.equal(classifyOverleafLink(value), null);
});

test("the ZIP guide opens only the current recognized link on an explicit button click", () => {
  const invite = "https://www.overleaf.com/1234567890exampletoken#fixtureHash";
  const input = Object.assign(new EventTarget(), { value: "" });
  const button = new EventTarget();
  const guide = { querySelector: () => button, hidden: true };
  const opened = [];
  attachOverleafZipGuide({ querySelector: () => guide }, input, {
    relayUrl: "https://relay.example.test",
    open: (...args) => opened.push(args),
  });
  input.value = PUBLIC_LINK;
  input.dispatchEvent(new Event("input"));
  assert.equal(guide.hidden, true);

  input.value = invite;
  input.dispatchEvent(new Event("input"));
  assert.equal(guide.hidden, false);
  assert.deepEqual(opened, []);
  button.dispatchEvent(new Event("click"));
  assert.deepEqual(opened, [[invite, "_blank", "noopener,noreferrer"]]);

  input.value = "https://unrelated.example";
  button.dispatchEvent(new Event("click"));
  assert.equal(opened.length, 1);
  input.dispatchEvent(new Event("input"));
  assert.equal(guide.hidden, true);
});

test("redacts public link values and relay details from source errors", async (t) => {
  await t.test("fixed relay category", async () => {
    const secret = "submitted-secret-token";
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: {
                code: "upstream_failure",
                message: secret,
                requestId: "private-request-id",
              },
            }),
            { status: 502, headers: { "Content-Type": "application/json" } },
          ),
      }),
      (error) => {
        assert.match(error.message, /source ZIP/u);
        assert.doesNotMatch(error.message, /TOKEN123|HASH12|submitted-secret|request-id/u);
        return true;
      },
    );
  });

  await t.test("network exception", async () => {
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () => {
          throw new Error(`request failed for ${PUBLIC_LINK}`);
        },
      }),
      (error) => {
        assert.match(error.message, /source ZIP/u);
        assert.doesNotMatch(error.message, /TOKEN123|HASH12|overleaf\.com/u);
        return true;
      },
    );
  });
});

test("rejects unexpected public-link response types and declared ZIP sizes", async (t) => {
  await t.test("response type", async () => {
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () =>
          new Response("not a ZIP", { headers: { "Content-Type": "text/html" } }),
      }),
      /unexpected response/u,
    );
  });

  await t.test("invalid declared size", async () => {
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () =>
          responseWithBlob(new Blob([ZIP_BYTES]), { "Content-Length": "unknown" }),
      }),
      /invalid ZIP size/u,
    );
  });

  await t.test("declared size over the limit", async () => {
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () =>
          responseWithBlob(new Blob([ZIP_BYTES]), {
            "Content-Length": String(LIMITS.compressedBytes + 1),
          }),
      }),
      /processing limit/u,
    );
  });

  await t.test("conflicting exposed size headers", async () => {
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () =>
          responseWithBlob(new Blob([ZIP_BYTES]), {
            "Content-Length": String(ZIP_BYTES.byteLength),
            "X-Source-Size": String(ZIP_BYTES.byteLength + 1),
          }),
      }),
      /invalid ZIP size/u,
    );
  });

  await t.test("declared size differs from the completed blob", async () => {
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () =>
          responseWithBlob(new Blob([ZIP_BYTES]), {
            "X-Source-Size": String(ZIP_BYTES.byteLength + 1),
          }),
      }),
      /invalid ZIP size/u,
    );
  });
});

test("rejects empty, oversized, and invalid ZIP blobs by actual content", async (t) => {
  await t.test("empty source", async () => {
    await assert.rejects(assertZipBlob(new Blob()), /source archive was empty/u);
  });

  await t.test("actual size over the limit", async () => {
    class OversizedBlob extends Blob {
      get size() {
        return LIMITS.compressedBytes + 1;
      }
    }
    const blob = new OversizedBlob([ZIP_BYTES], { type: "application/zip" });
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () => responseWithBlob(blob),
      }),
      /100 MiB processing limit/u,
    );
  });

  await t.test("invalid ZIP signature", async () => {
    await assert.rejects(
      loadOverleafSource({
        relayUrl: "https://relay.example.test",
        value: PUBLIC_LINK,
        fetchImpl: async () =>
          responseWithBlob(new Blob(["not a ZIP"], { type: "application/zip" })),
      }),
      /not a valid ZIP archive/u,
    );
  });

  for (const signature of [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
    [0x50, 0x4b, 0x07, 0x08],
  ]) {
    await assert.doesNotReject(assertZipBlob(new Blob([new Uint8Array(signature)])));
  }
});

test("propagates public-link aborts without replacing the abort reason", async () => {
  const controller = new AbortController();
  const abortReason = new DOMException("cancelled by user", "AbortError");
  const loading = loadOverleafSource({
    relayUrl: "https://relay.example.test",
    value: PUBLIC_LINK,
    signal: controller.signal,
    fetchImpl: async (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  });

  controller.abort(abortReason);
  await assert.rejects(loading, (error) => error === abortReason);
});

test("stops non-cooperative source loading at both abort boundaries", async (t) => {
  await t.test("after fetch resolution without consuming the response body", async () => {
    const controller = new AbortController();
    const abortReason = new DOMException("cancelled after fetch", "AbortError");
    const fetchResult = deferred();
    let bodyReads = 0;
    const loading = loadOverleafSource({
      relayUrl: "https://relay.example.test",
      value: PUBLIC_LINK,
      signal: controller.signal,
      fetchImpl: () => fetchResult.promise,
    });

    fetchResult.resolve({
      ok: true,
      headers: new Headers({ "Content-Type": "application/zip" }),
      async blob() {
        bodyReads += 1;
        return new Blob([ZIP_BYTES]);
      },
    });
    controller.abort(abortReason);

    const error = await loading.then(
      () => null,
      (reason) => reason,
    );
    assert.equal(error, abortReason);
    assert.equal(bodyReads, 0);
  });

  await t.test("after body consumption without validating the ZIP signature", async () => {
    const controller = new AbortController();
    const abortReason = new DOMException("cancelled during body read", "AbortError");
    const bodyStarted = deferred();
    const bodyResult = deferred();
    let signatureReads = 0;
    class SignatureTrackingBlob extends Blob {
      slice(...args) {
        signatureReads += 1;
        return super.slice(...args);
      }
    }
    const loading = loadOverleafSource({
      relayUrl: "https://relay.example.test",
      value: PUBLIC_LINK,
      signal: controller.signal,
      fetchImpl: async () => ({
        ok: true,
        headers: new Headers({ "Content-Type": "application/zip" }),
        blob() {
          bodyStarted.resolve();
          return bodyResult.promise;
        },
      }),
    });

    await bodyStarted.promise;
    controller.abort(abortReason);
    bodyResult.resolve(new SignatureTrackingBlob(["not a ZIP"]));

    const error = await loading.then(
      () => null,
      (reason) => reason,
    );
    assert.equal(error, abortReason);
    assert.equal(signatureReads, 0);
  });
});

test("sanitizes public-link ZIP filenames and bounds configured roots", async (t) => {
  await t.test("project-name header", async () => {
    const result = await loadOverleafSource({
      relayUrl: "https://relay.example.test",
      value: PUBLIC_LINK,
      fetchImpl: async () =>
        responseWithBlob(new Blob([ZIP_BYTES]), {
          "X-Project-Name": `${"a".repeat(130)}/résumé?.zip`,
          "X-Project-Root": "nested/".repeat(100),
        }),
    });
    assert.equal(result.name, "a".repeat(120));
    assert.equal(result.configuredRoot.length, 512);
  });

  await t.test("encoded disposition fallback", async () => {
    const result = await loadOverleafSource({
      relayUrl: "https://relay.example.test",
      value: PUBLIC_LINK,
      fetchImpl: async () =>
        responseWithBlob(new Blob([ZIP_BYTES]), {
          "Content-Disposition":
            "attachment; filename*=UTF-8''r%C3%A9vis%C3%A9d%2F%F0%9F%9A%80.zip",
        }),
    });
    assert.equal(result.name, "revised.zip");
  });
});
