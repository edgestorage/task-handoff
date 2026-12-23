import assert from "node:assert/strict";
import test from "node:test";
import { thctlDefinition } from "./src/managed-app-definitions/thctl/definition.ts";
import { managedAcpAppProviders } from "./src/managed-app-definitions/acp-agents.ts";

function recipePlatforms(definition) {
  return definition.distribution.recipes.flatMap((recipe) => recipe.platforms);
}

test("thctl managed app declares Windows support", () => {
  const definition = thctlDefinition({});
  assert.ok(recipePlatforms(definition).includes("win32"));
  assert.deepEqual(
    definition.distribution.recipes.map((recipe) => recipe.type),
    ["node-package"],
  );
});

test("ACP agent managed apps declare Windows support", () => {
  assert.deepEqual(
    managedAcpAppProviders.map((provider) => provider.id),
    ["gemini", "commandcode", "dsh"],
  );
  for (const provider of managedAcpAppProviders) {
    const definition = provider.definition({ env: {} });
    assert.ok(recipePlatforms(definition).includes("win32"), `${provider.id} should support Windows`);
  }
});
