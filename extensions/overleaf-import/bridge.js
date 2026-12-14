(() => {
  const site = "https://jaewonkim.me";
  if (location.origin !== site || window !== window.top) return;
  const namespace = "jaewon-overleaf-helper-v1";
  let active;

  window.addEventListener("message", ({ source, origin, data }) => {
    if (source !== window || origin !== site || data?.channel !== namespace || data.direction !== "request") return;
    if (data.type === "cancel" && data.id === active?.id) {
      active.port.disconnect();
      active = undefined;
      return;
    }
    if (
      data.type !== "request" || active || !navigator.userActivation.isActive ||
      !/^[a-f\d-]{36}$/u.test(data.id) || !/^[a-f\d]{24}$/iu.test(data.projectId)
    ) return;
    const id = data.id;
    const send = (message, transfer = []) => {
      window.postMessage({ ...message, channel: namespace, direction: "response", id }, site, transfer);
    };
    let port;
    try {
      port = chrome.runtime.connect({ name: "overleaf-tool-v1" });
      active = { id, port };
      port.onDisconnect.addListener(() => {
        if (active?.port !== port) return;
        active = undefined;
        send({ type: "disconnected" });
      });
      port.onMessage.addListener((message) => {
        if (active?.port !== port) return;
        if (message.type === "chunk") {
          const bytes = Uint8Array.from(atob(message.bytes), (char) => char.charCodeAt(0));
          send({ type: "chunk", bytes: bytes.buffer, declaredSize: message.declaredSize }, [bytes.buffer]);
          port.postMessage({ type: "received" });
        } else {
          send(message);
          if (message.type === "complete" || message.type === "error") {
            active = undefined;
            port.disconnect();
          }
        }
      });
      port.postMessage({ type: "request", projectId: data.projectId });
      send({ type: "connected" });
    } catch {
      active = undefined;
      port?.disconnect();
      send({ type: "error", code: "unavailable" });
    }
  });
})();
