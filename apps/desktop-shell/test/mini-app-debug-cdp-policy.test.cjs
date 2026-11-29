const assert = require("node:assert/strict");
const test = require("node:test");

const profile = require("../src/mini-app-debug-cdp-profile.json");
const {
  MINI_APP_DEBUG_CDP_PROFILE,
  MINI_APP_DEBUG_MAX_MESSAGE_BYTES,
  normalizeMiniAppDebugCdpMethod,
  supportsMiniAppDebugCdpEvent,
} = require("../src/mini-app-debug-cdp-policy.cjs");

test("the mini app CDP profile exposes debugging and profiling domains", () => {
  assert.equal(MINI_APP_DEBUG_CDP_PROFILE, "mini-app-cdp@1");
  assert.equal(MINI_APP_DEBUG_MAX_MESSAGE_BYTES, 2 * 1024 * 1024);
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
    "MiniAppDebug.trace",
  ]) {
    assert.equal(normalizeMiniAppDebugCdpMethod(method), method);
    assert.equal(supportsMiniAppDebugCdpEvent(method), true);
  }
});

test("the mini app CDP profile rejects host, cross-target, interception, and navigation access", () => {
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
    assert.equal(normalizeMiniAppDebugCdpMethod(method), undefined, method);
    assert.equal(supportsMiniAppDebugCdpEvent(method), false, method);
  }
  assert.equal(normalizeMiniAppDebugCdpMethod(" Page.reload "), "Page.reload");
});

test("the executable profile and protocol policy stay aligned", () => {
  assert.equal(profile.profile, MINI_APP_DEBUG_CDP_PROFILE);
  assert.equal(profile.maxMessageBytes, MINI_APP_DEBUG_MAX_MESSAGE_BYTES);
  assert.equal(profile.allowedDomains.includes("Fetch"), false);
  assert.equal(profile.allowedDomains.includes("Target"), false);
  assert.equal(profile.allowedDomains.includes("Browser"), false);
  assert.ok(profile.deniedMethods.includes("Page.navigate"));
});
