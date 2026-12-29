import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";

const sourceStep = fs.readFileSync(new URL("../src/apps/control-plane/new-instance/SourceStep.vue", import.meta.url), "utf8");
const runtimeStep = fs.readFileSync(new URL("../src/apps/control-plane/new-instance/RuntimeStep.vue", import.meta.url), "utf8");
const newInstanceModal = fs.readFileSync(new URL("../src/apps/control-plane/NewInstanceModal.vue", import.meta.url), "utf8");

test("new instance offers an independent workspace before folders and repositories", () => {
  const choices = Array.from(sourceStep.matchAll(/<ToggleGroupItem [^>]*value="([^"]+)"/g), (match) => match[1]);
  assert.deepEqual(choices, ["managed", "local-folder", "project"]);
  assert.match(sourceStep, /:model-value="sourceDraft.mode"\s+@update:model-value="selectMode"/);
  assert.match(sourceStep, /emit\("select-source-mode", mode\)/);
  assert.match(newInstanceModal, /const sourceDraft = reactive<SourceDraft>\(\{\s*mode: "managed",/);
});

test("new instances omit automatic agent config import controls and always disable them", () => {
  assert.match(newInstanceModal, /config:\s*\{\s*autoImportAgentConfigs: false,[\s\S]*?\}/);
  assert.doesNotMatch(newInstanceModal, /instanceDraft\.autoImportAgentConfigs/);
  assert.doesNotMatch(runtimeStep, /autoImportAgentConfigs|autoImportConfigs/);
});

test("local creation preserves the v0.0.84 source picker until the node supports primary folders", () => {
  assert.match(newInstanceModal, /<SourceStep\s+v-if="!managedLocalOnly"/);
  assert.match(newInstanceModal, /selectedRuntime\.value\?\.type === "local"\s+&& supportsNodeLocalInstancePrimaryFolder\(selectedNodeAgentCapabilities\.value\)/);
  assert.match(newInstanceModal, /managedLocalOnly\.value \? \{ managed: options\.managed, localFolder: false, git: false \}/);
  assert.match(sourceStep, /t\("instances\.create\.projectFolder"\)/);
  assert.match(sourceStep, /:aria-label="t\('instances\.create\.projectFolder'\)"/);
  assert.match(sourceStep, /t\("instances\.create\.projectFolderHint"\)/);
  assert.doesNotMatch(sourceStep, /instances\.create\.nodeFolder/);

  const zh = createControlPlaneI18nForTest("zh-CN").global;
  const en = createControlPlaneI18nForTest("en-US").global;
  assert.equal(zh.t("instances.create.localFolder"), "文件映射");
  assert.equal(zh.t("instances.create.projectFolder"), "节点文件夹");
  assert.match(zh.t("instances.create.projectFolderHint"), /工作区|容器/);
  assert.equal(en.t("instances.create.projectFolder"), "Node folder");
  assert.match(en.t("instances.create.projectFolderHint"), /workspace/);
});
