import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { compileTemplate, parse } from "vue/compiler-sfc";

const runtimeStep = fs.readFileSync(new URL("../src/apps/control-plane/new-instance/RuntimeStep.vue", import.meta.url), "utf8");
const newInstanceModal = fs.readFileSync(new URL("../src/apps/control-plane/NewInstanceModal.vue", import.meta.url), "utf8");
const sourceStep = fs.readFileSync(new URL("../src/apps/control-plane/new-instance/SourceStep.vue", import.meta.url), "utf8");

test("runtime selection precedes configuration and owns the only node selector", () => {
  assert.match(newInstanceModal, /ref<WizardStep>\("runtime"\)/);
  assert.match(newInstanceModal, /id: "runtime"[\s\S]*id: "source"/);
  assert.doesNotMatch(newInstanceModal + sourceStep, /sourceDraft\.nodeId/);
  const node = runtimeStep.indexOf('v-model="runtimeDraft.nodeId"');
  const runtime = runtimeStep.indexOf('v-model="runtimeDraft.runtimeId"');
  const name = runtimeStep.indexOf('v-model="instanceDraft.name"');
  const workspace = runtimeStep.indexOf('<slot />');
  const models = runtimeStep.indexOf('<ModelEntitySelection');
  assert.ok(node >= 0 && node < runtime && runtime < name && name < workspace && workspace < models);
});

test("runtime selection localizes built-in runtime names instead of rendering raw node labels", () => {
  assert.match(runtimeStep, /runtimeDisplayName\(runtime, t\)/);
  assert.match(runtimeStep, /runtimeDisplayName\(selectedRuntime, t\)/);
  assert.doesNotMatch(runtimeStep, /\{\{\s*runtime\.name\s*\}\}/);
  assert.doesNotMatch(runtimeStep, /selectedRuntime\.name/);
});

test("navigation checks the runtime before any source, and creation checks both", () => {
  assert.match(newInstanceModal, /target === "runtime" \|\| !runtimeBlockedReason\.value/);
  assert.match(newInstanceModal, /!sourceBlockedReason\.value && !runtimeBlockedReason\.value/);
  assert.match(newInstanceModal, /if \(changed \|\| !available\)[\s\S]*sourceDraft\.localPath = "";[\s\S]*instanceDraft\.retainGitCredential = false;/);
  assert.match(runtimeStep, /v-if="selectedRuntime\?\.type === 'docker'" class="environment-source-field"/);
});

test("managed creation requests a workspace without a folder or repository", () => {
  assert.match(newInstanceModal, /start: true/);
  assert.doesNotMatch(newInstanceModal, /startControlledInstance|startInBackground/);
  assert.match(newInstanceModal, /runtimeWorkspaceCapabilities\(selectedRuntime\.value\)/);
  assert.match(newInstanceModal, /sourceDraft\.mode === "managed"\s*\? \{ source: \{ type: "managed" as const \} \}/);
  assert.doesNotMatch(newInstanceModal, /sourceDraft\.localFolderId = items\[0\]/);
  assert.match(sourceStep, /v-if="canSelectManaged"/);
  assert.match(sourceStep, /v-if="canSelectLocalFolder"/);
  assert.match(sourceStep, /v-if="canSelectGit"/);
});
test("instance wizard templates compile without structural errors", () => {
  for (const [filename, source] of Object.entries({ runtimeStep, sourceStep, newInstanceModal })) {
    const { descriptor, errors } = parse(source, { filename });
    assert.deepEqual(errors, []);
    assert.deepEqual(compileTemplate({ filename, id: filename, source: descriptor.template.content }).errors, []);
  }
});
