import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const surface = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/MiniAppSurface.vue", import.meta.url),
  "utf8",
);
const packageMaterializer = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/miniAppPackage.ts", import.meta.url),
  "utf8",
);
const frontendLoader = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/miniAppFrontendLoader.ts", import.meta.url),
  "utf8",
);

test("mini-app Web surface uses a credential-free sandbox, restricted origin and navigation guard", () => {
  assert.match(surface, /<iframe[\s\S]*sandbox="allow-scripts"/);
  assert.doesNotMatch(surface, /allow-same-origin|allow-top-navigation|allow-popups/);
  assert.match(surface, /@load="handleFrameLoad"/);
  assert.match(surface, /v-if="!frameSrc \|\| !frameReady"/);
  assert.match(surface, /:data-ready="frameReady"/);
  assert.match(surface, /frameReady\.value = true/);
  assert.match(surface, /\.mini-app-frame \{[^}]*background: transparent;[^}]*opacity: 0;/);
  assert.match(surface, /\.mini-app-frame\[data-ready="true"\]/);
  assert.doesNotMatch(surface, /background: #fff/);
  assert.match(packageMaterializer, /default-src 'none'/);
  assert.match(packageMaterializer, /connect-src 'none'/);
  assert.match(packageMaterializer, /frame-src 'none'/);
  assert.match(packageMaterializer, /script-src data:/);
  assert.match(packageMaterializer, /createMiniAppNavigationGuardScript\(\)/);
  assert.match(surface, /MINI_APP_NAVIGATION_CHANNEL/);
  assert.match(surface, /miniAppFrontendLoader\(\)\.load/);
  assert.match(surface, /materializeMiniAppPackage\(/);
  assert.match(surface, /generation !== loadGeneration\) \{\s*await releaseOpening\(/);
  assert.match(packageMaterializer, /type = "importmap"/);
  assert.match(packageMaterializer, /entryUrl: createFileUrl\(html, "text\/html"\)/);
});

test("mini-app Web bridge uses a frame-owned MessagePort and never posts responses to the frame window", () => {
  assert.match(surface, /event\.source !== source/);
  assert.match(surface, /createMiniAppBridgePortHost/);
  assert.match(surface, /createMiniAppBridgePortBootstrapScript/);
  assert.match(surface, /acceptHandshake\(event\.data, event\.ports\?\.\[0\]\)/);
  assert.doesNotMatch(surface, /source\.postMessage\(response, "\*"\)/);
  assert.doesNotMatch(surface, /bridgeToken/);
  assert.doesNotMatch(surface, /createObjectURL|revokeObjectURL/);
  assert.match(frontendLoader, /sha256Hex\(bytes\)/);
  assert.match(frontendLoader, /subtle\.digest\("SHA-256"/);
  assert.doesNotMatch(surface, /canHostSecureMiniAppBridge\(\)/);
  assert.doesNotMatch(surface, /instanceFile|instanceArtifact|readInstancePackage/);
});
