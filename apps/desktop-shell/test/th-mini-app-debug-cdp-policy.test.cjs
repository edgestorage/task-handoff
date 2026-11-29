const assert = require("node:assert/strict");
const test = require("node:test");

const profile = require("../src/th-mini-app-debug-cdp-profile.json");
const {
  TH_MINI_APP_DEBUG_CDP_PROFILE,
  TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES,
  normalizeThMiniAppDebugCdpMethod,
  supportsThMiniAppDebugCdpEvent,
} = require("../src/th-mini-app-debug-cdp-policy.cjs");

test("the TH Mini App CDP profile exposes debugging and profiling domains", () => {
  assert.equal(TH_MINI_APP_DEBUG_CDP_PROFILE, "th-mini-app-cdp@1");
  assert.equal(TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES, 2 * 1024 * 1024);
  for (const method of [
    "Page.reload",
    "Runtime.evaluate",
    "Console.enable",
    "Log.enable",
    "DOM.getDocument",
    "CSS.getComputedStyleForNode",
    "Network.enable",
    "Debugger.setBreakpointByUrl",
    "Profiler.start",
    "Page.captureScreenshot",
    "ThMiniAppDebug.trace",
  ]) {
    assert.equal(normalizeThMiniAppDebugCdpMethod(method), method);
    assert.equal(supportsThMiniAppDebugCdpEvent(method), true);
  }
});

test("the TH Mini App CDP profile rejects host, cross-target, interception, and navigation access", () => {
  for (const method of [
    "Browser.getVersion",
    "Target.attachToTarget",
    "Target.createTarget",
    "Fetch.enable",
    "Page.navigate",
    "Page",
    "Runtime.evaluate\nTarget.attachToTarget",
    "",
  ]) {
    assert.equal(normalizeThMiniAppDebugCdpMethod(method), undefined, method);
    assert.equal(supportsThMiniAppDebugCdpEvent(method), false, method);
  }
  assert.equal(normalizeThMiniAppDebugCdpMethod(" Page.reload "), "Page.reload");
});

test("the executable profile and protocol policy stay aligned", () => {
  assert.equal(profile.profile, TH_MINI_APP_DEBUG_CDP_PROFILE);
  assert.equal(profile.maxMessageBytes, TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES);
  assert.equal(profile.allowedDomains.includes("Fetch"), false);
  assert.equal(profile.allowedDomains.includes("Target"), false);
  assert.equal(profile.allowedDomains.includes("Browser"), false);
  assert.ok(profile.deniedMethods.includes("Page.navigate"));
});
