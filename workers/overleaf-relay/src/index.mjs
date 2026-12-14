const OVERLEAF_ORIGIN = "https://www.overleaf.com";
const TOKEN_PAGE_BYTES = 1024 * 1024;
const GRANT_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const UPSTREAM_IDLE_TIMEOUT_MILLISECONDS = 30_000;
const UPSTREAM_SOURCE_TIMEOUT_MILLISECONDS = 75_000;

const SAFE_ERROR_MESSAGES = Object.freeze({
  invalid_request: "The request could not be read.",
  invalid_overleaf_url: "Enter a supported Overleaf view or guest share link.",
  guest_access_unavailable: "This Overleaf share link did not allow a guest to download the source.",
  method_not_allowed: "This endpoint accepts POST requests only.",
  origin_forbidden: "This browser origin is not allowed.",
  source_too_large: "The Overleaf source archive exceeds the size limit.",
  unsupported_media_type: "Send the request as JSON.",
  upstream_failure: "Overleaf could not provide this public project right now.",
});

class RelayError extends Error {
  constructor(code, status) {
    super(code);
    this.name = "RelayError";
    this.code = code;
    this.status = status;
  }
}

function fail(code, status) {
  throw new RelayError(code, status);
}

function requestId() {
  return crypto.randomUUID();
}

function allowedOrigins(env) {
  return new Set(
    String(env?.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

function corsHeaders(origin) {
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Expose-Headers": "Content-Disposition, Content-Length, X-Project-Name, X-Project-Root, X-Source-Size",
    Vary: "Origin",
  };
}

function errorResponse(error, id, origin) {
  const known = error instanceof RelayError;
  const code = known ? error.code : "upstream_failure";
  const status = known ? error.status : 502;
  return Response.json(
    {
      error: {
        code,
        message: SAFE_ERROR_MESSAGES[code] ?? SAFE_ERROR_MESSAGES.upstream_failure,
        requestId: id,
      },
    },
    {
      status,
      headers: {
        ...corsHeaders(origin),
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

function parseMaximumBytes(env) {
  const value = Number(env?.MAX_SOURCE_BYTES ?? DEFAULT_MAX_SOURCE_BYTES);
  if (!Number.isSafeInteger(value) || value <= 0) return DEFAULT_MAX_SOURCE_BYTES;
  return Math.min(value, DEFAULT_MAX_SOURCE_BYTES);
}

function parseViewUrl(value) {
  if (typeof value !== "string" || value.length > 2048) {
    fail("invalid_overleaf_url", 400);
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    fail("invalid_overleaf_url", 400);
  }

  if (
    url.protocol !== "https:"
    || url.hostname !== "www.overleaf.com"
    || url.port
    || url.username
    || url.password
    || url.search
  ) {
    fail("invalid_overleaf_url", 400);
  }

  const path = url.pathname.match(/^\/read\/([A-Za-z0-9_-]{6,128})\/?$/);
  const hash = url.hash.match(/^#([A-Za-z0-9_-]{4,256})$/);
  const sharedProject = url.pathname.match(/^\/project\/([a-f0-9]{24})\/share\/?$/i);
  if (sharedProject && hash && hash[1].length >= 16) {
    const projectId = sharedProject[1];
    const pagePath = `/project/${projectId}/share`;
    return {
      kind: "share",
      projectId,
      token: hash[1],
      pagePath,
      pageUrl: OVERLEAF_ORIGIN + pagePath,
      grantPath: pagePath + "/validate",
    };
  }
  if (!path || !hash) fail("invalid_overleaf_url", 400);

  const token = path[1];
  return {
    token,
    hash: `#${hash[1]}`,
    pagePath: `/read/${token}`,
    pageUrl: `${OVERLEAF_ORIGIN}/read/${token}`,
    grantPath: `/read/${token}/grant`,
  };
}

function isRedirect(response) {
  return response.status >= 300 && response.status < 400;
}

function validateSameOriginTarget(value, expectedPath) {
  let target;
  try {
    target = new URL(value, OVERLEAF_ORIGIN);
  } catch {
    fail("upstream_failure", 502);
  }
  if (
    target.origin !== OVERLEAF_ORIGIN
    || target.username
    || target.password
    || target.search
    || target.hash
    || !expectedPath.test(target.pathname)
  ) {
    fail("upstream_failure", 502);
  }
  return target.href;
}

function abortReason(signal) {
  return signal?.reason instanceof Error
    ? signal.reason
    : new DOMException("Overleaf request was aborted.", "AbortError");
}

function upstreamTimers(dependencies) {
  return Object.freeze({
    clearTimeoutImpl: typeof dependencies?.clearTimeout === "function"
      ? dependencies.clearTimeout
      : globalThis.clearTimeout,
    setTimeoutImpl: typeof dependencies?.setTimeout === "function"
      ? dependencies.setTimeout
      : globalThis.setTimeout,
  });
}

function createUpstreamDeadline({ clearTimeoutImpl, setTimeoutImpl }) {
  const controller = new AbortController();
  let closed = false;
  let timeoutId = null;

  function close() {
    if (closed) return;
    closed = true;
    if (timeoutId !== null) clearTimeoutImpl(timeoutId);
    timeoutId = null;
  }

  function refresh() {
    if (closed || controller.signal.aborted) return;
    if (timeoutId !== null) clearTimeoutImpl(timeoutId);
    timeoutId = setTimeoutImpl(() => {
      controller.abort(new DOMException(
        "Overleaf did not make progress in time.",
        "TimeoutError",
      ));
    }, UPSTREAM_IDLE_TIMEOUT_MILLISECONDS);
  }

  refresh();
  return Object.freeze({ close, refresh, signal: controller.signal });
}

function createSourceDeadline({ clearTimeoutImpl, setTimeoutImpl }) {
  const controller = new AbortController();
  let closed = false;
  const timeoutId = setTimeoutImpl(() => {
    controller.abort(new DOMException(
      "Overleaf did not finish this source in time.",
      "TimeoutError",
    ));
  }, UPSTREAM_SOURCE_TIMEOUT_MILLISECONDS);
  return Object.freeze({
    close() {
      if (closed) return;
      closed = true;
      clearTimeoutImpl(timeoutId);
    },
    signal: controller.signal,
  });
}

function linkedAbortSignal(...signals) {
  const controller = new AbortController();
  const listeners = [];
  const abort = (signal) => {
    if (!controller.signal.aborted) controller.abort(abortReason(signal));
  };
  for (const signal of signals) {
    if (!signal) continue;
    if (signal.aborted) abort(signal);
    else {
      const listener = () => abort(signal);
      signal.addEventListener("abort", listener, { once: true });
      listeners.push([signal, listener]);
    }
  }
  return Object.freeze({
    close() {
      for (const [signal, listener] of listeners) {
        signal.removeEventListener("abort", listener);
      }
    },
    signal: controller.signal,
  });
}

function awaitWithAbort(value, signal) {
  if (!signal) return Promise.resolve(value);
  if (signal.aborted) return Promise.reject(abortReason(signal));
  let onAbort;
  const aborted = new Promise((_resolve, reject) => {
    onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([Promise.resolve(value), aborted]).finally(() => {
    signal.removeEventListener("abort", onAbort);
  });
}

async function timedFetch(fetchImpl, url, options, timers, sourceSignal) {
  const deadline = createUpstreamDeadline(timers);
  const linked = linkedAbortSignal(deadline.signal, sourceSignal);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    linked.close();
    deadline.close();
  };
  try {
    const pendingResponse = Promise.resolve().then(() => fetchImpl(url, {
      ...options,
      signal: linked.signal,
    }));
    void pendingResponse.then((lateResponse) => {
      if (linked.signal.aborted) {
        void lateResponse?.body?.cancel().catch(() => {});
      }
    }, () => {});
    const response = await awaitWithAbort(pendingResponse, linked.signal);
    deadline.refresh();
    return Object.freeze({ close, refresh: deadline.refresh, response, signal: linked.signal });
  } catch {
    close();
    fail("upstream_failure", 502);
  }
}

async function safeFetch(
  fetchImpl,
  url,
  options,
  expectedRedirectPath,
  timers,
  sourceSignal,
) {
  let nextUrl = url;
  for (let redirects = 0; redirects <= 2; redirects += 1) {
    const fetched = await timedFetch(fetchImpl, nextUrl, {
      ...options,
      cache: "no-store",
      redirect: "manual",
    }, timers, sourceSignal);
    const { response } = fetched;
    if (!isRedirect(response)) return fetched;
    void response.body?.cancel().catch(() => {});
    fetched.close();
    const location = response.headers.get("Location");
    if (!location || redirects === 2) fail("upstream_failure", 502);
    nextUrl = validateSameOriginTarget(location, expectedRedirectPath);
  }
  fail("upstream_failure", 502);
}

function validateDeclaredTextSize(headers, maximumBytes, code, status) {
  const declared = headers.get("Content-Length");
  if (declared !== null) {
    const size = Number(declared);
    if (!Number.isSafeInteger(size) || size < 0 || size > maximumBytes) {
      fail(code, status);
    }
  }
}

async function readWithSignal(reader, signal) {
  if (!signal) return reader.read();
  if (signal.aborted) {
    void reader.cancel(abortReason(signal)).catch(() => {});
    throw abortReason(signal);
  }
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      void reader.cancel(abortReason(signal)).catch(() => {});
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([reader.read(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function readLimitedBytes(
  stream,
  maximumBytes,
  code,
  status,
  { signal, onProgress } = {},
) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      let result;
      try {
        result = await readWithSignal(reader, signal);
      } catch {
        fail(code, status);
      }
      if (result.done) break;
      const chunk = result.value instanceof Uint8Array
        ? result.value
        : new Uint8Array(result.value);
      if (total + chunk.byteLength > maximumBytes) {
        void reader.cancel().catch(() => {});
        fail(code, status);
      }
      chunks.push(chunk);
      total += chunk.byteLength;
      onProgress?.();
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readLimitedText(response, maximumBytes, options) {
  validateDeclaredTextSize(
    response.headers,
    maximumBytes,
    "upstream_failure",
    502,
  );
  const bytes = await readLimitedBytes(
    response.body,
    maximumBytes,
    "upstream_failure",
    502,
    options,
  );
  return new TextDecoder().decode(bytes);
}

async function readLimitedRequestText(request, maximumBytes) {
  validateDeclaredTextSize(
    request.headers,
    maximumBytes,
    "invalid_request",
    400,
  );
  const bytes = await readLimitedBytes(
    request.body,
    maximumBytes,
    "invalid_request",
    400,
  );
  return new TextDecoder().decode(bytes);
}

function metaContent(html, expectedName) {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = new Map();
    for (const attribute of match[0].matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attributes.set(attribute[1].toLowerCase(), attribute[2] ?? attribute[3] ?? "");
    }
    if (attributes.get("name") === expectedName) return attributes.get("content") ?? "";
  }
  return "";
}

function sessionCookie(headers) {
  const setCookies = typeof headers.getSetCookie === "function"
    ? headers.getSetCookie()
    : [headers.get("Set-Cookie") ?? ""];
  for (const header of setCookies) {
    const match = header.match(/(?:^|,\s*)overleaf_session2=([^;,\s]+)/);
    if (!match) continue;
    const value = match[1];
    if (value.length <= 4096 && /^[\x21-\x7e]+$/.test(value) && !/[,;]/.test(value)) {
      return value;
    }
  }
  return "";
}

function safeMetadataValue(value, maximumLength = 4096) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= maximumLength
    && !/[\u0000-\u001f\u007f]/.test(value);
}

async function requestGrant(fetchImpl, view, timers, sourceSignal) {
  const isShare = view.kind === "share";
  const pageRequest = await safeFetch(
    fetchImpl,
    view.pageUrl,
    { method: "GET", headers: { Accept: "text/html" } },
    new RegExp(`^${view.pagePath}/?$`),
    timers,
    sourceSignal,
  );
  let cookie;
  let csrf;
  let grantUrl;
  try {
    const pageResponse = pageRequest.response;
    if (pageResponse.status !== 200 || !/^text\/html\b/i.test(pageResponse.headers.get("Content-Type") ?? "")) {
      void pageResponse.body?.cancel().catch(() => {});
      fail("upstream_failure", 502);
    }
    cookie = sessionCookie(pageResponse.headers);
    const html = await readLimitedText(pageResponse, TOKEN_PAGE_BYTES, {
      onProgress: pageRequest.refresh,
      signal: pageRequest.signal,
    });
    csrf = metaContent(html, "ol-csrfToken");
    if (!cookie || !safeMetadataValue(csrf)) fail("upstream_failure", 502);
    if (isShare) {
      grantUrl = OVERLEAF_ORIGIN + view.grantPath;
    } else {
      const postUrl = metaContent(html, "ol-postUrl");
      if (!safeMetadataValue(postUrl, 2048)) fail("upstream_failure", 502);
      grantUrl = validateSameOriginTarget(postUrl, new RegExp(`^${view.grantPath}$`));
    }
  } finally {
    pageRequest.close();
  }

  const grantRequest = await timedFetch(fetchImpl, grantUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "manual",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Cookie: `overleaf_session2=${cookie}`,
        "X-CSRF-Token": csrf,
        ...(isShare ? { Origin: OVERLEAF_ORIGIN, Referer: view.pageUrl } : {}),
      },
      body: JSON.stringify(isShare ? { token: view.token } : {
        confirmedByUser: false,
        tokenHashPrefix: view.hash,
      }),
    }, timers, sourceSignal);
  try {
    const grantResponse = grantRequest.response;
    if (isShare && [401, 403, 404].includes(grantResponse.status)) {
      void grantResponse.body?.cancel().catch(() => {});
      fail("guest_access_unavailable", 403);
    }
    if (
      grantResponse.status !== 200
      || isRedirect(grantResponse)
      || !/^application\/json\b/i.test(grantResponse.headers.get("Content-Type") ?? "")
    ) {
      void grantResponse.body?.cancel().catch(() => {});
      fail("upstream_failure", 502);
    }

    const text = await readLimitedText(grantResponse, GRANT_RESPONSE_BYTES, {
      onProgress: grantRequest.refresh,
      signal: grantRequest.signal,
    });
    let grant;
    try {
      grant = JSON.parse(text);
    } catch {
      fail("upstream_failure", 502);
    }
    if (isShare) {
      // The validation request can establish a guest session without joining a project.
      // Never call the separate acceptance endpoint, even when the link is valid.
      if (grant?.valid !== true || !grant.redirect ||
        (typeof grant.redirect === "string" && /^\/login(?:[/?#]|$)/.test(grant.redirect))) {
        fail("guest_access_unavailable", 403);
      }
      if (grant.redirect !== true) {
        if (typeof grant.redirect !== "string") fail("upstream_failure", 502);
        validateSameOriginTarget(grant.redirect, new RegExp(`^/project/${view.projectId}/?$`, "i"));
      }
      return {
        cookie: sessionCookie(grantResponse.headers) || cookie,
        projectId: view.projectId,
      };
    }
    if (grant?.grantAnonymousAccess !== "readOnly" || typeof grant.redirect !== "string") {
      fail("upstream_failure", 502);
    }

    let redirect;
    try {
      redirect = new URL(grant.redirect, OVERLEAF_ORIGIN);
    } catch {
      fail("upstream_failure", 502);
    }
    const project = redirect.pathname.match(/^\/project\/([a-f0-9]{24})\/?$/i);
    if (
      redirect.origin !== OVERLEAF_ORIGIN
      || redirect.username
      || redirect.password
      || redirect.search
      || redirect.hash
      || !project
    ) {
      fail("upstream_failure", 502);
    }

    return {
      cookie: sessionCookie(grantResponse.headers) || cookie,
      projectId: project[1],
    };
  } finally {
    grantRequest.close();
  }
}

function validateDeclaredZipSize(response, maximumBytes) {
  const header = response.headers.get("Content-Length");
  if (header === null) return null;
  if (!/^\d+$/.test(header)) fail("upstream_failure", 502);
  const size = Number(header);
  if (!Number.isSafeInteger(size) || size < 4) fail("upstream_failure", 502);
  if (size > maximumBytes) fail("source_too_large", 413);
  return size;
}

async function validatedZipStream(
  response,
  maximumBytes,
  declaredSize,
  { onFinish, onProgress, signal } = {},
) {
  const contentType = response.headers.get("Content-Type") ?? "";
  if (!/^(?:application\/(?:zip|x-zip-compressed|octet-stream))\b/i.test(contentType) || !response.body) {
    fail("upstream_failure", 502);
  }

  const reader = response.body.getReader();
  const initialChunks = [];
  const prefix = [];
  let total = 0;
  let finished = false;
  let streamController = null;
  let onAbort = null;

  function finish() {
    if (finished) return;
    finished = true;
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    onFinish?.();
  }

  async function nextChunk() {
    try {
      return await readWithSignal(reader, signal);
    } catch {
      throw new RelayError("upstream_failure", 502);
    }
  }

  try {
    while (prefix.length < 4) {
      const result = await nextChunk();
      if (result.done) break;
      const chunk = result.value instanceof Uint8Array
        ? result.value
        : new Uint8Array(result.value);
      total += chunk.byteLength;
      if (total > maximumBytes) {
        void reader.cancel().catch(() => {});
        fail("source_too_large", 413);
      }
      if (declaredSize !== null && total > declaredSize) {
        void reader.cancel().catch(() => {});
        fail("upstream_failure", 502);
      }
      initialChunks.push(chunk);
      onProgress?.();
      for (const byte of chunk) {
        if (prefix.length === 4) break;
        prefix.push(byte);
      }
    }
  } catch (error) {
    finish();
    if (error instanceof RelayError) throw error;
    fail("upstream_failure", 502);
  }

  const signature = prefix.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (!["504b0304", "504b0506", "504b0708"].includes(signature)) {
    void reader.cancel().catch(() => {});
    finish();
    fail("upstream_failure", 502);
  }

  onAbort = () => {
    void reader.cancel(abortReason(signal)).catch(() => {});
    streamController?.error(new RelayError("upstream_failure", 502));
    finish();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  return new ReadableStream({
    start(controller) {
      streamController = controller;
      if (signal?.aborted) {
        onAbort();
        return;
      }
      for (const chunk of initialChunks) controller.enqueue(chunk);
    },
    async pull(controller) {
      if (signal?.aborted) {
        onAbort();
        return;
      }
      let result;
      try {
        result = await nextChunk();
      } catch {
        controller.error(new RelayError("upstream_failure", 502));
        finish();
        return;
      }
      if (result.done) {
        if (declaredSize !== null && total !== declaredSize) {
          controller.error(new RelayError("upstream_failure", 502));
          finish();
          return;
        }
        controller.close();
        finish();
        return;
      }
      const chunk = result.value instanceof Uint8Array
        ? result.value
        : new Uint8Array(result.value);
      total += chunk.byteLength;
      if (total > maximumBytes) {
        void reader.cancel().catch(() => {});
        controller.error(new RelayError("source_too_large", 413));
        finish();
        return;
      }
      if (declaredSize !== null && total > declaredSize) {
        void reader.cancel().catch(() => {});
        controller.error(new RelayError("upstream_failure", 502));
        finish();
        return;
      }
      onProgress?.();
      controller.enqueue(chunk);
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
}

async function relayArchive(fetchImpl, view, env, timers, sourceDeadline) {
  const { cookie, projectId } = await requestGrant(
    fetchImpl,
    view,
    timers,
    sourceDeadline.signal,
  );
  const zipPath = `/project/${projectId}/download/zip`;
  const zipRequest = await safeFetch(
    fetchImpl,
    `${OVERLEAF_ORIGIN}${zipPath}`,
    {
      method: "GET",
      headers: {
        Accept: "application/zip, application/octet-stream;q=0.9",
        Cookie: `overleaf_session2=${cookie}`,
      },
    },
    new RegExp(`^${zipPath}/?$`),
    timers,
    sourceDeadline.signal,
  );
  try {
    const zipResponse = zipRequest.response;
    if (zipResponse.status !== 200) {
      void zipResponse.body?.cancel().catch(() => {});
      if (view.kind === "share" && [401, 403, 404].includes(zipResponse.status)) {
        fail("guest_access_unavailable", 403);
      }
      fail("upstream_failure", 502);
    }

    const maximumBytes = parseMaximumBytes(env);
    const declaredSize = validateDeclaredZipSize(zipResponse, maximumBytes);
    const body = await validatedZipStream(zipResponse, maximumBytes, declaredSize, {
      onFinish() {
        zipRequest.close();
        sourceDeadline.close();
      },
      onProgress: zipRequest.refresh,
      signal: zipRequest.signal,
    });
    return { body, declaredSize };
  } catch (error) {
    zipRequest.close();
    sourceDeadline.close();
    throw error;
  }
}

export async function handleRequest(request, env, dependencies = {}) {
  const id = requestId();
  const origin = request.headers.get("Origin");
  const originAllowed = !origin || allowedOrigins(env).has(origin);

  try {
    if (!originAllowed) fail("origin_forbidden", 403);

    if (request.method === "OPTIONS") {
      if (!origin) fail("origin_forbidden", 403);
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders(origin),
          "Access-Control-Allow-Headers": "Content-Type, X-Amz-Content-Sha256",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Max-Age": "86400",
          "Cache-Control": "no-store",
        },
      });
    }
    if (request.method !== "POST") fail("method_not_allowed", 405);
    if (!/^application\/json\b/i.test(request.headers.get("Content-Type") ?? "")) {
      fail("unsupported_media_type", 415);
    }

    const requestText = await readLimitedRequestText(request, 4096);
    let submitted;
    try {
      submitted = JSON.parse(requestText);
    } catch {
      fail("invalid_request", 400);
    }

    const view = parseViewUrl(submitted?.url);
    const fetchImpl = dependencies.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") fail("upstream_failure", 502);
    const timers = upstreamTimers(dependencies);
    const sourceDeadline = createSourceDeadline(timers);
    let archive;
    try {
      archive = await relayArchive(fetchImpl, view, env, timers, sourceDeadline);
    } catch (error) {
      sourceDeadline.close();
      throw error;
    }

    return new Response(archive.body, {
      status: 200,
      headers: {
        ...corsHeaders(origin),
        "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="overleaf-project-source.zip"',
        "Content-Type": "application/zip",
        ...(archive.declaredSize === null ? {} : {
          "Content-Length": String(archive.declaredSize),
          "X-Source-Size": String(archive.declaredSize),
        }),
        "X-Content-Type-Options": "nosniff",
        "X-Project-Name": "overleaf-project",
      },
    });
  } catch (error) {
    return errorResponse(error, id, originAllowed ? origin : null);
  }
}

export default {
  fetch(request, env) {
    return handleRequest(request, env, { fetch: globalThis.fetch });
  },
};
