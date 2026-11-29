const { contextBridge, ipcRenderer } = require("electron");

const CHANNEL = "task-handoff.th-mini-app-sdk";
const CHANNEL_VERSION = 1;
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const MAX_TOKEN_LENGTH = 200;
let listener;

function byteLength(value) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function isBridgeResponse(value) {
  return Boolean(value)
    && typeof value === "object"
    && value.channel === CHANNEL
    && value.version === CHANNEL_VERSION
    && value.type === "response"
    && typeof value.requestId === "string"
    && typeof value.ok === "boolean";
}

function isBridgeEnvelope(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.token !== "string" || value.token.length < 16 || value.token.length > MAX_TOKEN_LENGTH) return false;
  const request = value.request;
  return Boolean(request)
    && typeof request === "object"
    && request.channel === CHANNEL
    && request.version === CHANNEL_VERSION
    && request.type === "request"
    && typeof request.requestId === "string";
}

ipcRenderer.on("task-handoff:th-mini-app-debug-bridge-message", (_event, response) => {
  if (!isBridgeResponse(response) || byteLength(response) > MAX_MESSAGE_BYTES) return;
  if (typeof listener !== "function") return;
  try {
    listener(response);
  } catch {
    // The App owns delivery failures; the host never retries a response.
  }
});

contextBridge.exposeInMainWorld("taskHandoffThMiniAppDebugBridge", {
  send(envelope) {
    if (!isBridgeEnvelope(envelope) || byteLength(envelope) > MAX_MESSAGE_BYTES) return false;
    ipcRenderer.send("task-handoff:th-mini-app-debug-bridge-send", { token: envelope.token, request: envelope.request });
    return true;
  },
  onMessage(callback) {
    listener = typeof callback === "function" ? callback : undefined;
    return () => {
      if (listener === callback) listener = undefined;
    };
  },
  close() {
    ipcRenderer.send("task-handoff:th-mini-app-debug-bridge-close");
  },
});
