import assert from "node:assert/strict";
import test from "node:test";

import {
  modelSelectionIdentity,
  sameModelSelectionRef,
} from "../src/components/ai-session/modelSelectionRef.ts";

test("entity and built-in selections with the same display and upstream names stay distinct", () => {
  const entity = {
    modelEntityId: "mdl_one",
    modelName: "shared-model",
    modelUpstreamName: "shared-upstream",
  };
  const builtin = {
    builtinProvider: "openai",
    modelName: "shared-model",
    modelUpstreamName: "shared-upstream",
  };

  assert.equal(sameModelSelectionRef(entity, builtin), false);
  assert.notEqual(modelSelectionIdentity(entity), modelSelectionIdentity(builtin));
});

test("built-in comparison uses the executable identity across display renames", () => {
  const builtin = {
    builtinProvider: "openai",
    modelName: "GPT-5",
    modelUpstreamName: "gpt-5",
  };

  assert.equal(sameModelSelectionRef(builtin, { ...builtin, modelName: "Renamed GPT-5" }), true);
  assert.equal(sameModelSelectionRef(builtin, { ...builtin, modelUpstreamName: "gpt-5.1" }), false);
  assert.equal(sameModelSelectionRef(builtin, { ...builtin, builtinProvider: "other" }), false);
});

test("entity comparison prefers stable upstream identity over a shared display label", () => {
  const first = {
    modelEntityId: "mdl_one",
    modelName: "Shared label",
    modelUpstreamName: "upstream-a",
  };

  assert.equal(sameModelSelectionRef(first, { ...first, modelUpstreamName: "upstream-b" }), false);
  assert.equal(sameModelSelectionRef(first, { ...first, modelEntityId: "mdl_two" }), false);
  assert.equal(sameModelSelectionRef(first, { ...first, modelName: "Renamed label" }), true);
});

test("entity records without upstream identity keep legacy name matching and drafts", () => {
  const entity = {
    modelEntityId: "mdl_one",
    modelName: "legacy-model",
  };

  assert.equal(sameModelSelectionRef(entity, { modelEntityId: "mdl_one", modelName: "legacy-model" }), true);
  assert.equal(sameModelSelectionRef(entity, { modelName: "legacy-model" }), true);
  assert.equal(sameModelSelectionRef(entity, { modelName: "other-model" }), false);
});
