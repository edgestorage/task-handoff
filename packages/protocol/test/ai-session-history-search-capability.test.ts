import assert from "node:assert/strict";
import test from "node:test";
import { controlledInstanceSupportsAiSessionHistorySearch, normalizeControlledInstanceCapabilities } from "../src/control-plane.ts";

test("AI session history search is additive and disabled for older capability documents", () => {
  assert.equal(normalizeControlledInstanceCapabilities({ features: { aiSessionHistorySearch: true } }).features.aiSessionHistorySearch, true);
  assert.equal(controlledInstanceSupportsAiSessionHistorySearch({ features: { aiSessionHistorySearch: true } }), true);
  assert.equal(controlledInstanceSupportsAiSessionHistorySearch({ features: { aiSessionWorkspaceCheckout: true } }), false);
  assert.equal(controlledInstanceSupportsAiSessionHistorySearch({ features: { aiSessionHistorySearch: "yes" } }), false);
});
