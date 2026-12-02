import assert from "node:assert/strict";
import test from "node:test";
import {
  assistantPortraitActionDuration,
  assistantPortraitActionIds,
  pickAssistantPortraitAction,
} from "../src/components/assistantPortraitActions.ts";

test("assistant portrait random selection covers every action", () => {
  for (const [index, action] of assistantPortraitActionIds.entries()) {
    const random = () => (index + .5) / assistantPortraitActionIds.length;
    assert.equal(pickAssistantPortraitAction(random), action);
  }
});

test("assistant portrait random selection never immediately repeats", () => {
  for (const excluded of assistantPortraitActionIds) {
    for (let index = 0; index < assistantPortraitActionIds.length - 1; index++) {
      const random = () => (index + .5) / (assistantPortraitActionIds.length - 1);
      assert.notEqual(pickAssistantPortraitAction(random, excluded), excluded);
    }
  }
});

test("assistant portrait actions have bounded durations", () => {
  for (const action of assistantPortraitActionIds) {
    assert.ok(assistantPortraitActionDuration(action) >= 500);
    assert.ok(assistantPortraitActionDuration(action) <= 1000);
  }
});
