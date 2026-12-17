import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("the quick installer dialog switches script source next to the copy action", () => {
  const dialog = read("src/apps/control-plane/settings/NodeAgentInstallDialog.vue");
  assert.match(dialog, /<NodeAgentInstallerSourceToggle v-if="installMethod === 'host'" v-model="installerSource" \/>/);
  assert.match(dialog, /installerSource = ref<NodeAgentInstallerSource>\(DEFAULT_NODE_AGENT_INSTALLER_SOURCE\)/);
  assert.match(dialog, /installerSource: installerSource\.value/);
  assert.doesNotMatch(dialog, /installerSource\.value = DEFAULT_NODE_AGENT_INSTALLER_SOURCE|controlPlaneUrl\.value = props.initialControlPlaneUrl/);
  assert.match(dialog, /watch\(\[command, \(\) => props.joinToken\], .*copied.value = undefined/);
  assert.match(dialog, /joinToken && !expired && command/);
  assert.match(dialog, /:disabled="busy \|\| !validUrl"/);
});

test("Helm installation distinguishes loading from an unavailable release and allows a manual retry", () => {
  const panel = read("src/apps/control-plane/settings/NodeAgentHelmInstallPanel.vue");
  assert.match(panel, /release.isFetching.value \? 'settings.kubernetes.checkingRelease' : 'settings.kubernetes.unavailable'/);
  assert.match(panel, /@click="release.refetch\(\)"/);
  assert.match(panel, /enabled: \(\) => props.modelValue === 'kubernetes'/);
});

test("the installer source switch names the repository source GitHub", () => {
  const toggle = read("src/apps/control-plane/settings/NodeAgentInstallerSourceToggle.vue");
  assert.match(toggle, /value="github"/);
  assert.match(toggle, /settings\.nodeDialogs\.installerSourceGitHub/);
  assert.doesNotMatch(toggle, /installerSourceCloud|value="cloud"/);
});
