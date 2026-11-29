const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  externalNavigationUrl,
  isAllowedControlPlaneNavigation,
  isAllowedEmbeddedBrowserFrameUrl,
  isAllowedEmbeddedBrowserUrl,
  isAllowedThMiniAppFrameNavigation,
} = require("../src/navigation-policy.cjs");

const controlPlaneOrigin = "http://127.0.0.1:18081";
const mainSource = fs.readFileSync(path.resolve(__dirname, "../src/main.cjs"), "utf8");
const preloadSource = fs.readFileSync(path.resolve(__dirname, "../src/preload.cjs"), "utf8");

test("control-plane navigation only allows the trusted origin", () => {
  assert.equal(isAllowedControlPlaneNavigation("http://127.0.0.1:18081/story/one", controlPlaneOrigin), true);
  assert.equal(isAllowedControlPlaneNavigation("https://127.0.0.1:18081/story/one", controlPlaneOrigin), false);
  assert.equal(isAllowedControlPlaneNavigation("http://127.0.0.1:18082/story/one", controlPlaneOrigin), false);
  assert.equal(isAllowedControlPlaneNavigation("http://localhost:18081/story/one", controlPlaneOrigin), false);
  assert.equal(isAllowedControlPlaneNavigation("https://www.baidu.com/", controlPlaneOrigin), false);
  assert.equal(isAllowedControlPlaneNavigation("file:///tmp/story.md", controlPlaneOrigin), false);
  assert.equal(isAllowedControlPlaneNavigation("about:blank", controlPlaneOrigin), true);
});

test("external navigation delegates only supported URLs to the system", () => {
  assert.equal(externalNavigationUrl("https://www.baidu.com/"), "https://www.baidu.com/");
  assert.equal(externalNavigationUrl("mailto:owner@example.com"), "mailto:owner@example.com");
  assert.equal(externalNavigationUrl("file:///tmp/story.md"), undefined);
  assert.equal(externalNavigationUrl("javascript:alert(1)"), undefined);
});

test("embedded browser main frames stay HTTP(S) while challenge subframes allow srcdoc and HTTP(S) blobs", () => {
  assert.equal(isAllowedEmbeddedBrowserUrl("https://dash.cloudflare.com/login"), true);
  assert.equal(isAllowedEmbeddedBrowserUrl("about:blank"), true);
  assert.equal(isAllowedEmbeddedBrowserUrl("blob:https://challenges.cloudflare.com/abc"), false);
  assert.equal(isAllowedEmbeddedBrowserUrl("about:srcdoc"), false);
  assert.equal(isAllowedEmbeddedBrowserFrameUrl("about:srcdoc"), true);
  assert.equal(isAllowedEmbeddedBrowserFrameUrl("about:blank"), true);
  assert.equal(isAllowedEmbeddedBrowserFrameUrl("blob:https://challenges.cloudflare.com/abc"), true);
  assert.equal(isAllowedEmbeddedBrowserFrameUrl("blob:http://127.0.0.1:8080/worker"), true);
  assert.equal(isAllowedEmbeddedBrowserFrameUrl("blob:null/abc"), false);
  assert.equal(isAllowedEmbeddedBrowserFrameUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedEmbeddedBrowserFrameUrl("data:text/html,hello"), false);
});

test("th-mini-app frames stay on the authorized tokenized entry document", () => {
  const token = "a".repeat(43);
  const otherToken = "b".repeat(43);
  const entry = `http://127.0.0.1:18081/api/th-mini-app-runtime/${token}/pages/index.html`;
  assert.equal(isAllowedThMiniAppFrameNavigation(entry, "about:blank", controlPlaneOrigin), true);
  assert.equal(isAllowedThMiniAppFrameNavigation(`${entry}?tab=one`, entry, controlPlaneOrigin), true);
  assert.equal(isAllowedThMiniAppFrameNavigation(`${entry}#section`, entry, controlPlaneOrigin), true);
  assert.equal(isAllowedThMiniAppFrameNavigation(`http://127.0.0.1:18081/api/th-mini-app-runtime/${token}/pages/other.html`, entry, controlPlaneOrigin), false);
  assert.equal(isAllowedThMiniAppFrameNavigation(`http://127.0.0.1:18081/api/th-mini-app-runtime/${otherToken}/pages/index.html`, entry, controlPlaneOrigin), false);
  assert.equal(isAllowedThMiniAppFrameNavigation("https://example.com/leak?secret=1", entry, controlPlaneOrigin), false);
  assert.equal(isAllowedThMiniAppFrameNavigation("http://127.0.0.1:18081/story", entry, controlPlaneOrigin), false);
  assert.equal(isAllowedThMiniAppFrameNavigation("data:text/html,hello", entry, controlPlaneOrigin), false);
  assert.equal(isAllowedThMiniAppFrameNavigation("blob:http://127.0.0.1:18081/asset", entry, controlPlaneOrigin), false);
  assert.equal(isAllowedThMiniAppFrameNavigation("https://example.com", "http://127.0.0.1:18081/story", controlPlaneOrigin), undefined);
});

test("both control-plane window kinds install the cross-origin navigation guard", () => {
  assert.match(mainSource, /webContents\.on\("will-navigate", blockExternalNavigation\)/);
  assert.match(mainSource, /webContents\.on\("will-redirect", blockExternalNavigation\)/);
  assert.match(mainSource, /webContents\.on\("will-frame-navigate"[\s\S]*isAllowedThMiniAppFrameNavigation/);
  assert.match(mainSource, /guardControlPlaneNavigation\(mainWindow\.webContents, navigationOrigin\(url\)\)/);
  assert.match(mainSource, /guardControlPlaneNavigation\(controlPlaneWindow\.webContents, parsedUrl\.origin\)/);
  assert.match(preloadSource, /thMiniAppFrameNavigationGuard: true/);
});
