import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const surface = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/MiniAppSurface.vue", import.meta.url),
  "utf8",
);
const frontendLoader = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/miniAppFrontendLoader.ts", import.meta.url),
  "utf8",
);

test("mini-app Web surface loads the server-injected token document in a credential-free sandbox", () => {
  assert.match(surface, /<iframe[\s\S]*sandbox="allow-scripts"/);
  assert.doesNotMatch(surface, /allow-same-origin|allow-top-navigation|allow-popups/);
  assert.match(surface, /@load="handleFrameLoad"/);
  assert.match(surface, /v-if="!frameSrc \|\| !frameReady"/);
  assert.match(surface, /:data-ready="frameReady"/);
  assert.match(surface, /frameReady\.value = true/);
  assert.match(surface, /\.mini-app-frame \{[^}]*background: transparent;[^}]*opacity: 0;/);
  assert.match(surface, /\.mini-app-frame\[data-ready="true"\]/);
  assert.doesNotMatch(surface, /background: #fff/);
  assert.match(surface, /MINI_APP_NAVIGATION_CHANNEL/);
  assert.doesNotMatch(surface, /miniAppFrontendLoader|materializeMiniAppPackage/);
  assert.match(surface, /authorizeEntryDocument\(/);
  assert.match(surface, /entry\.entryDocumentUrl/);
  assert.match(surface, /new URL\(entry\.entryDocumentUrl, window\.location\.href\)\.href/);
  assert.doesNotMatch(surface, /DOMParser|createMiniAppEntryDocument|runtimeEntryUrl|runtimeBaseUrl/);
  assert.doesNotMatch(surface, /createObjectURL|revokeObjectURL|new Blob/);
  assert.doesNotMatch(surface, /createMiniAppBridgePortBootstrapScript/);
  assert.match(surface, /async function abandonLease\(/);
  assert.match(surface, /generation !== loadGeneration\) \{\s*await abandonLease\(/);
});

test("mini-app Web bridge uses a frame-owned MessagePort and never posts responses to the frame window", () => {
  assert.match(surface, /event\.source !== source/);
  assert.match(surface, /createMiniAppBridgePortHost/);
  assert.match(surface, /lease\.app\.hasBackend/);
  assert.match(surface, /acceptHandshake\(event\.data, event\.ports\?\.\[0\]\)/);
  assert.doesNotMatch(surface, /source\.postMessage\(response, "\*"\)/);
  assert.doesNotMatch(surface, /bridgeToken/);
  assert.match(surface, /bridgeSession \? \{ bridgeSessionId: bridgeSession\.id, handshakeNonce \} : \{\}/);
  assert.doesNotMatch(surface, /createEntryUrl:/);
  assert.doesNotMatch(surface, /createFileUrl:/);
  assert.doesNotMatch(surface, /data:text\/html/);
  assert.match(frontendLoader, /sha256Hex\(bytes\)/);
  assert.match(frontendLoader, /subtle\.digest\("SHA-256"/);
  assert.doesNotMatch(surface, /canHostSecureMiniAppBridge\(\)/);
  assert.doesNotMatch(surface, /instanceFile|instanceArtifact|readInstancePackage/);
});
