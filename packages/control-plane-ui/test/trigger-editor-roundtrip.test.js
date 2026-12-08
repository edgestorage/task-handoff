import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const view = fs.readFileSync(new URL("../src/apps/control-plane/triggers/ControlPlaneTriggersView.vue", import.meta.url), "utf8");

test("trigger editor round-trips every optional behavior and display field", () => {
  assert.match(view, /createForm\.description = config\.description \|\| "";/);
  assert.match(view, /description: createForm\.description\.trim\(\) \|\| undefined/);
  assert.match(view, /createForm\.maxConcurrentRuns = String\(config\.policy\.maxConcurrentRuns\);/);
  assert.match(view, /maxConcurrentRuns: boundedInteger\(createForm\.maxConcurrentRuns, 1, 1, 20\)/);
  assert.match(view, /createForm\.agent = config\.source\.agent \|\| "";/);
  assert.match(view, /agent: createForm\.agent\.trim\(\) \|\| undefined/);
});

test("trigger editor exposes the round-tripped fields instead of hiding preserved state", () => {
  assert.match(view, /<Textarea v-model="createForm\.description"/);
  assert.match(view, /<Input v-model="createForm\.agent"/);
  assert.match(view, /<Input v-model="createForm\.maxConcurrentRuns"[^>]*max="20"/);
  assert.match(view, /<ControlPlaneTimePicker[^>]+v-model="createForm\.timeOfDay"/);
  assert.doesNotMatch(view, /type="time"/);
});

test("editing a different source starts from clean defaults before populating its config", () => {
  assert.match(view, /function beginEdit\(trigger: TriggerBoardItem\)[\s\S]*?resetCreateForm\(\);\s*populateForm\(trigger\.config\);/);
});

test("editing saves through the stable template identity and prompts for one-time propagation", () => {
  assert.match(view, /editingTemplateId\.value = trigger\.templateId \|\| trigger\.configHash;/);
  assert.match(view, /updateControlPlaneTriggerTemplate\(editingTemplateId\.value \|\| editingHash\.value, input\)/);
  assert.doesNotMatch(view, /updateControlPlaneTrigger\(editingHash/);
  assert.match(view, /openPropagationPrompt\(updateResult\)/);
  assert.match(view, /propagationEnabled\.value = false;/);
  assert.match(view, /defaultTriggerTemplatePropagationSelection\(result\.candidates\)/);
});

test("template propagation is explicit, excludes forks by default, and reports partial results separately", () => {
  assert.match(view, /<Checkbox :model-value="propagationEnabled"/);
  assert.match(view, /:disabled="!propagationEnabled"/);
  assert.match(view, /includeForked: selected\.some\(\(entry\) => entry\.candidate\.forked\)|buildTriggerTemplatePropagationRequest/);
  assert.match(view, /summarizeTriggerTemplatePropagation/);
  assert.match(view, /triggers\.propagation\.failedItems/);
  assert.match(view, /triggers\.propagation\.failedTargets/);
  assert.match(view, /void refresh\(\);/);
});
