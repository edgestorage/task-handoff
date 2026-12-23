import assert from "node:assert/strict";
import test from "node:test";
import {
  ControlledInstanceSchema,
  InstanceConfigInputSchema,
  UpdateInstanceInputSchema,
  sanitizeStoredControlledInstance,
} from "../src/control-plane.ts";

test("Codex login is not a persisted preference or a writable instance switch", () => {
  for (const enabled of [true, false]) {
    const config = { codexBuiltinProviderEnabled: enabled, codexHomeMode: "taskhandoff" };
    const stored = sanitizeStoredControlledInstance({ id: "inst_legacy", config }) as { config: unknown };
    for (const parsed of [ControlledInstanceSchema.shape.config.parse(stored.config), InstanceConfigInputSchema.parse(config), UpdateInstanceInputSchema.parse({ config }).config!]) {
      assert.equal("codexBuiltinProviderEnabled" in parsed, false);
      assert.equal(parsed.codexHomeMode, "taskhandoff");
    }
  }
});
