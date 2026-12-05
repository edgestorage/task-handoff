import assert from "node:assert/strict";
import test from "node:test";
import { eventTopic } from "../src/events.ts";

test("browser events use the browser topic", () => {
  assert.equal(eventTopic("browser.access.request.changed"), "browser");
  assert.equal(eventTopic("browser.access.changed"), "browser");
  assert.equal(eventTopic("browser.creation-context.changed"), "browser");
  assert.equal(eventTopic("browser.creation.changed"), "browser");
  assert.equal(eventTopic("browser.registry.changed"), "browser");
});
