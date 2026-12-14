import { isProjectId } from "./download.mjs";

const SITE = "https://jaewonkim.me";
const PATHS = new Set(["/tools/", "/tools/change-marker/"]);
const APPROVE = chrome.runtime.getURL("approve.html");
let pending;

function allowedTool(sender) {
  try {
    const url = new URL(sender.url);
    return sender.id === chrome.runtime.id && sender.frameId === 0 &&
      url.origin === SITE && PATHS.has(url.pathname);
  } catch {
    return false;
  }
}

function close(request) {
  if (pending !== request) return;
  pending = undefined;
  clearTimeout(request.expires);
  if (request.windowId !== undefined) void chrome.windows.remove(request.windowId).catch(() => {});
  request.tool.disconnect();
  request.approver?.disconnect();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "overleaf-tool-v1" && allowedTool(port.sender)) {
    port.onMessage.addListener(async (message) => {
      if (message?.type !== "request" || !isProjectId(message.projectId)) return;
      if (pending) {
        if (pending.tool !== port) port.postMessage({ type: "error", code: "busy" });
        return;
      }
      const request = { key: crypto.randomUUID(), projectId: message.projectId, tool: port };
      pending = request;
      request.expires = setTimeout(() => close(request), 150000);
      port.onDisconnect.addListener(() => close(request));
      try {
        const popup = await chrome.windows.create({
          url: APPROVE + "#" + request.key,
          type: "popup",
          width: 490,
          height: 380,
          focused: true,
        });
        if (pending !== request) {
          if (popup?.id !== undefined) void chrome.windows.remove(popup.id).catch(() => {});
          return;
        }
        request.windowId = popup.id;
        port.postMessage({ type: "waiting" });
      } catch {
        if (pending !== request) return;
        port.postMessage({ type: "error", code: "unavailable" });
        close(request);
      }
    });
    return;
  }

  const request = pending;
  if (!request || request.approver || port.sender?.id !== chrome.runtime.id ||
    port.sender?.url?.split("#")[0] !== APPROVE || port.name !== "overleaf-approve-v1:" + request.key) return;
  request.approver = port;
  port.onDisconnect.addListener(() => {
    if (pending !== request) return;
    request.tool.postMessage({ type: "error", code: "cancelled" });
    close(request);
  });
  request.tool.onMessage.addListener((message) => {
    if (pending === request && message?.type === "received") port.postMessage({ type: "received" });
  });
  port.onMessage.addListener((message) => {
    if (pending !== request || request.finished) return;
    if (!["start", "chunk", "complete", "error"].includes(message?.type)) return;
    request.tool.postMessage(message);
    if (message.type === "complete" || message.type === "error") request.finished = true;
  });
  port.postMessage({ type: "project", id: request.projectId, site: SITE });
});
