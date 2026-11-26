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

test("mini-app Web surface uses a credential-free sandbox, restricted origin and navigation guard", () => {
  assert.match(surface, /<iframe[\s\S]*sandbox="allow-scripts"/);
  assert.doesNotMatch(surface, /allow-same-origin|allow-top-navigation|allow-popups/);
  assert.match(surface, /@load="handleFrameLoad"/);
  assert.match(packageMaterializer, /default-src 'none'/);
  assert.match(packageMaterializer, /connect-src 'none'/);
  assert.match(packageMaterializer, /frame-src 'none'/);
  assert.match(packageMaterializer, /script-src blob:/);
  assert.match(packageMaterializer, /createMiniAppNavigationGuardScript\(\)/);
  assert.match(surface, /MINI_APP_NAVIGATION_CHANNEL/);
  assert.match(surface, /materializeMiniAppPackage\(/);
  assert.match(packageMaterializer, /type = "importmap"/);
  assert.match(packageMaterializer, /entryUrl: createBlobUrl\(html, "text\/html"\)/);
});

test("mini-app Web bridge only accepts messages from the current frame", () => {
  assert.match(surface, /event\.source !== source/);
  assert.match(surface, /source\.postMessage\(response, "\*"\)/);
  assert.match(surface, /revokeObjectURL/);
  assert.match(surface, /canHostSecureMiniAppBridge\(\)/);
  assert.doesNotMatch(surface, /instanceFile|instanceArtifact|readInstancePackage/);
});
