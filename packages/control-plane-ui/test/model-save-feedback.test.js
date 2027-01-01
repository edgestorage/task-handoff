import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as vue from "vue";

test("model saves show feedback after the editor resets", async () => {
  const source = readFileSync(
    new URL("../src/apps/control-plane/settings/useModelSettings.ts", import.meta.url),
    "utf8",
  );
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const toasts = [];
  let pending = false;
  const modules = {
    vue,
    "@task-handoff/protocol/control-plane": { MODEL_REQUEST_MAPPING_PRESETS: [] },
    "../../../api/queries": {
      createModel: async (payload) => ({ ...payload, id: "created" }),
      updateModel: async (_id, payload) => ({
        model: payload,
        locations: pending ? [{ state: "pending", message: "Node unavailable" }] : [{ state: "synced" }],
      }),
    },
    "../useControlPlaneToasts": {
      showControlPlaneToast: (...args) => toasts.push(args),
    },
    "../../../i18n/apiError.ts": { translateApiError: () => "Save failed" },
  };
  const exports = {};
  new Function("require", "exports", code)((name) => modules[name] ?? {}, exports);
  const scope = vue.effectScope();
  const settings = scope.run(() => exports.useModelSettings({
    errorText: () => "error",
    models: () => [{ id: "existing", name: "Old" }],
    nodes: () => [],
    onModelDeleted: () => {},
    refreshModels: async () => {},
    translate: (key, values) => values?.name ? `${values.name} saved.` : key,
  }));
  const fill = () => Object.assign(settings.settingsModel, {
    name: "Example",
    endpoint: "https://example.test/v1",
    key: "test-key",
    modelNames: [{ name: "example-model", order: 100 }],
  });
  try {
    fill();
    assert.equal(await settings.saveModel(), true);
    assert.deepEqual(toasts, [["Example saved.", "success"]]);
    assert.equal(settings.settingsModel.name, "");

    fill();
    settings.editingModelId.value = "existing";
    assert.equal(await settings.saveModel(), true);
    assert.deepEqual(toasts.at(-1), ["Example saved.", "success"]);

    fill();
    pending = true;
    settings.editingModelId.value = "existing";
    assert.equal(await settings.saveModel(), true);
    assert.deepEqual(toasts.at(-1), ["Node unavailable", "info"]);

    fill();
    modules["../../../api/queries"].createModel = async () => { throw new Error("offline"); };
    assert.equal(await settings.saveModel(), false);
    assert.deepEqual(toasts.at(-1), ["Save failed", "error"]);
  } finally {
    scope.stop();
  }
});
