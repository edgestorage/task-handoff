const profile = require("./th-mini-app-debug-cdp-profile.json");

const ALLOWED_DOMAINS = new Set(profile.allowedDomains);
const DENIED_METHODS = new Set(profile.deniedMethods);

function normalizeCdpMethod(value) {
  const method = typeof value === "string" ? value.trim() : "";
  if (!method || method.length > 240 || !/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/.test(method)) return undefined;
  if (DENIED_METHODS.has(method)) return undefined;
  if (!ALLOWED_DOMAINS.has(method.slice(0, method.indexOf(".")))) return undefined;
  return method;
}

function assertThMiniAppDebugCdpMethod(value) {
  const method = normalizeCdpMethod(value);
  if (!method) {
    throw Object.assign(new Error("TH_MINI_APP_DEBUG_CDP_METHOD_DENIED"), { code: "TH_MINI_APP_DEBUG_CDP_METHOD_DENIED" });
  }
  return method;
}

function supportsThMiniAppDebugCdpEvent(value) {
  return normalizeCdpMethod(value) !== undefined;
}

module.exports = {
  TH_MINI_APP_DEBUG_CDP_PROFILE: profile.profile,
  TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES: profile.maxMessageBytes,
  assertThMiniAppDebugCdpMethod,
  normalizeThMiniAppDebugCdpMethod: normalizeCdpMethod,
  supportsThMiniAppDebugCdpEvent,
};
