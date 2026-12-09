import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";

const source = async (path) => fs.readFile(new URL(`../src/${path}`, import.meta.url), "utf8");

test("workbench offers instance selection when no detail is selected", async () => {
  const [workbench, selectionEmpty] = await Promise.all([
    source("apps/control-plane/ControlPlaneWorkbench.vue"),
    source("apps/control-plane/instance-detail/InstanceSelectionEmpty.vue"),
  ]);

  assert.match(
    workbench,
    /<InstanceSelectionEmpty\s+v-else-if="!standaloneMode && instanceViewMode && !settingsMode && !activeInstanceWithAiSessions && !board\.error\.value"/,
  );
  assert.ok(workbench.indexOf("<InstanceSelectionEmpty") < workbench.indexOf("<InstanceDetail"));
  assert.match(selectionEmpty, /v-for="instance in instances"/);
  assert.match(selectionEmpty, /@click="\$emit\('selectInstance', instance\.id\)"/);
  assert.match(selectionEmpty, /t\("instances\.detail\.loadingInstances"\)/);
});
