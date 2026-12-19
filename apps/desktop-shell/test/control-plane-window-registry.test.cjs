const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { createControlPlaneWindowRegistry } = require("../src/control-plane-window-registry.cjs");

function fakeWindow() {
  const window = new EventEmitter();
  window.destroyed = false;
  window.focused = 0;
  window.shown = 0;
  window.isDestroyed = () => window.destroyed;
  window.isMinimized = () => false;
  window.show = () => { window.shown += 1; };
  window.focus = () => { window.focused += 1; };
  window.closed = 0;
  window.close = () => { window.closed += 1; window.destroyed = true; window.emit("closed"); };
  return window;
}

test("registry keeps one independent window per instance", () => {
  const registry = createControlPlaneWindowRegistry();
  const first = fakeWindow();
  const duplicate = fakeWindow();
  assert.equal(registry.register(first, { kind: "instance-detail", instanceId: "a" }).action, "registered");
  const result = registry.register(duplicate, { kind: "instance-detail", instanceId: "a" });
  assert.equal(result.action, "focused");
  assert.equal(result.window, first);
  assert.equal(first.focused, 1);
  assert.equal(registry.metadata(duplicate), undefined);
});

test("switch focuses an existing owner without releasing current instance", () => {
  const registry = createControlPlaneWindowRegistry();
  const first = fakeWindow();
  const second = fakeWindow();
  registry.register(first, { kind: "instance-detail", instanceId: "a" });
  registry.register(second, { kind: "instance-detail", instanceId: "b" });
  assert.deepEqual(registry.switchInstance(first, "b"), { action: "focused", instanceId: "b", focused: true });
  assert.equal(registry.metadata(first).instanceId, "a");
  assert.equal(second.focused, 1);
});

test("registry keeps one global owner for each static simple-window view", () => {
  const registry = createControlPlaneWindowRegistry();
  const first = fakeWindow();
  const duplicate = fakeWindow();
  assert.equal(registry.register(first, { kind: "simple-window", key: "story" }).action, "registered");
  const result = registry.register(duplicate, { kind: "simple-window", key: "story" });
  assert.equal(result.action, "focused");
  assert.equal(result.window, first);
  assert.equal(first.focused, 1);
  assert.equal(registry.metadata(duplicate), undefined);
});

test("identity switching converts unowned views and focuses an existing target without changing the source", () => {
  const registry = createControlPlaneWindowRegistry();
  const instance = fakeWindow();
  const story = fakeWindow();
  const board = fakeWindow();
  registry.register(instance, { kind: "instance-detail", instanceId: "a" });
  registry.register(story, { kind: "simple-window", key: "story" });

  assert.deepEqual(registry.switchIdentity(instance, "story"), {
    action: "focused",
    key: "story",
    focused: true,
  });
  assert.equal(registry.metadata(instance).instanceId, "a");
  assert.equal(story.focused, 1);

  assert.deepEqual(registry.switchIdentity(instance, "board"), { action: "switched", key: "board" });
  assert.equal(registry.metadata(instance).key, "board");
  assert.equal(registry.focusIdentity("instance:a"), undefined);
  assert.equal(registry.focusIdentity("board").window, instance);

  assert.deepEqual(registry.switchInstance(story, "a"), { action: "switched", instanceId: "a" });
  assert.equal(registry.metadata(story).key, "instance:a");
  assert.equal(registry.focusIdentity("story"), undefined);
  registry.register(board, { kind: "simple-window", key: "story" });
  assert.equal(registry.focusIdentity("story").window, board);
});

test("switch rebinds an unowned instance and close releases ownership", () => {
  const registry = createControlPlaneWindowRegistry();
  const first = fakeWindow();
  registry.register(first, { kind: "instance-detail", instanceId: "a" });
  assert.deepEqual(registry.switchInstance(first, "b"), { action: "switched", instanceId: "b" });
  assert.equal(registry.focusInstance("a"), undefined);
  first.destroyed = true;
  first.emit("closed");
  assert.equal(registry.focusInstance("b"), undefined);
});

test("repository windows do not claim instance ownership", () => {
  const registry = createControlPlaneWindowRegistry();
  const repository = fakeWindow();
  const detail = fakeWindow();
  registry.register(repository, { kind: "repository" });
  assert.equal(registry.register(detail, { kind: "instance-detail", instanceId: "a" }).action, "registered");
  assert.equal(registry.windows().length, 2);
});

test("switch rejects unregistered and non-instance sender windows", () => {
  const registry = createControlPlaneWindowRegistry();
  const unregistered = fakeWindow();
  const repository = fakeWindow();
  registry.register(repository, { kind: "repository" });
  assert.deepEqual(registry.switchInstance(unregistered, "a"), { action: "error", code: "not-instance-window" });
  assert.deepEqual(registry.switchInstance(repository, "a"), { action: "error", code: "not-instance-window" });
  assert.deepEqual(registry.switchIdentity(repository, "story"), { action: "error", code: "not-simple-window" });
  assert.deepEqual(registry.switchIdentity(unregistered, "story"), { action: "error", code: "not-simple-window" });
  assert.deepEqual(registry.switchIdentity(unregistered, "bad/id"), { action: "error", code: "invalid-identity-key" });
});

test("explicit shutdown closes and releases every registered child window", () => {
  const registry = createControlPlaneWindowRegistry();
  const repository = fakeWindow();
  const detail = fakeWindow();
  registry.register(repository, { kind: "repository" });
  registry.register(detail, { kind: "instance-detail", instanceId: "a" });
  registry.closeAll();
  assert.equal(repository.closed, 1);
  assert.equal(detail.closed, 1);
  assert.equal(registry.windows().length, 0);
  assert.equal(registry.focusInstance("a"), undefined);
});

test("closing a static identity releases it for a later owner", () => {
  const registry = createControlPlaneWindowRegistry();
  const first = fakeWindow();
  const second = fakeWindow();
  registry.register(first, { kind: "simple-window", key: "ai" });
  first.close();
  assert.equal(registry.focusIdentity("ai"), undefined);
  assert.equal(registry.register(second, { kind: "simple-window", key: "ai" }).action, "registered");
  assert.equal(registry.focusIdentity("ai").window, second);
});
