import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const surface = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/MiniAppSurface.vue", import.meta.url),
  "utf8",
);
const iframeHost = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/MiniAppIframeHost.vue", import.meta.url),
  "utf8",
);
const controller = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/miniAppSurfaceController.ts", import.meta.url),
  "utf8",
);
const frontendLoader = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/miniAppFrontendLoader.ts", import.meta.url),
  "utf8",
);

test("mini-app Web surface loads the server-injected token document in a credential-free sandbox", () => {
  assert.match(iframeHost, /<iframe[\s\S]*sandbox="allow-scripts"/);
  assert.doesNotMatch(iframeHost, /allow-same-origin|allow-top-navigation|allow-popups/);
  assert.match(iframeHost, /@load="\$emit\('frameLoad'\)"/);
  assert.match(iframeHost, /v-if="!entryDocumentUrl \|\| !frameReady"/);
  assert.match(iframeHost, /:data-ready="frameReady"/);
  assert.match(iframeHost, /\.mini-app-frame \{[^}]*background: transparent;[^}]*opacity: 0;/);
  assert.match(iframeHost, /\.mini-app-frame\[data-ready="true"\]/);
  assert.doesNotMatch(iframeHost, /background: #fff/);
  assert.match(iframeHost, /MINI_APP_NAVIGATION_CHANNEL/);
  assert.doesNotMatch(controller, /miniAppFrontendLoader|materializeMiniAppPackage/);
  assert.match(controller, /authorizeEntryDocument\(/);
  assert.match(controller, /entry\.entryDocumentUrl/);
  assert.match(surface, /new URL\(url, window\.location\.href\)\.href/);
  assert.doesNotMatch(controller, /DOMParser|createMiniAppEntryDocument|runtimeEntryUrl|runtimeBaseUrl/);
  assert.doesNotMatch(controller, /createObjectURL|revokeObjectURL|new Blob/);
  assert.doesNotMatch(controller, /createMiniAppBridgePortBootstrapScript/);
  assert.match(controller, /async function abandonLease\(/);
  assert.match(controller, /generation !== loadGeneration\) \{\s*await abandonLease\(/);
});

test("mini-app Web bridge uses a frame-owned MessagePort and never posts responses to the frame window", () => {
  assert.match(iframeHost, /event\.source !== source/);
  assert.match(controller, /createMiniAppBridgePortHost/);
  assert.match(controller, /lease\.app\.hasBackend/);
  assert.match(iframeHost, /event\.ports\?\.\[0\]/);
  assert.doesNotMatch(iframeHost, /source\.postMessage\(response, "\*"\)/);
  assert.doesNotMatch(controller, /bridgeToken/);
  assert.match(controller, /const needsBridgeSession = lease\.app\.hasBackend \|\| debugMode\(\)[\s\S]*?bridgeSessionId: bridgeSession\.id, handshakeNonce/);
  assert.doesNotMatch(controller, /createEntryUrl:/);
  assert.doesNotMatch(controller, /createFileUrl:/);
  assert.doesNotMatch(controller, /data:text\/html/);
  assert.match(frontendLoader, /sha256Hex\(bytes\)/);
  assert.match(frontendLoader, /subtle\.digest\("SHA-256"/);
  assert.doesNotMatch(controller, /canHostSecureMiniAppBridge\(\)/);
  assert.doesNotMatch(controller, /instanceFile|instanceArtifact|readInstancePackage/);
});

test("backend traces are scoped to the active debug surface and cleared when that surface changes", () => {
  assert.match(surface, /backendTraces\.value = \[\];/);
  assert.match(surface, /input\.surfaceRef !== surface\.surfaceRef/);
  assert.match(surface, /input\.targetRef !== surface\.targetRef/);
  assert.match(surface, /input\.debugSessionRef !== surface\.debugSessionRef/);
  assert.match(surface, /applyMiniAppDebugTrace\(backendTraces\.value, input\.trace\)/);
});
