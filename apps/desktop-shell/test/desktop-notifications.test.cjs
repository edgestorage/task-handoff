const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { createDesktopNotifications } = require("../src/desktop-notifications.cjs");

const target = { scope: "current", nodeId: "node", instanceId: "instance", id: "notice", revision: 2 };
const input = { title: "TaskHandoff", body: "New notification", target };

function setup() {
  const notices = [];
  const opened = [];
  const failures = [];
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); this.options = options; }
    show() { notices.push(this); }
    close() { this.closed = true; this.emit("close"); }
  }
  const center = createDesktopNotifications({ Notification, canPresent: (instanceId) => instanceId === "instance",
    open: (value) => opened.push(value), reportFailure: () => failures.push(true) });
  return { center, Notification, notices, opened, failures };
}

test("only eligible notices reach the OS and a timed-out Windows toast remains clickable once", () => {
  const { center, notices, opened } = setup();
  assert.equal(center.show({ ...input, target: { ...target, instanceId: "foreground" } }), false);
  assert.equal(center.show({ ...input, target: { ...target, revision: 0 } }), false);
  assert.equal(center.show({ ...input, title: " " }), false);
  assert.equal(center.show(input), true);
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].options, { title: input.title, body: input.body });
  notices[0].emit("close", { reason: "timedOut" });
  notices[0].emit("click");
  notices[0].emit("click");
  assert.deepEqual(opened, [target]);
});

test("reading a notice closes only the matching desktop target in the current account", () => {
  const { center, notices, opened } = setup();
  center.show(input);
  center.show({ ...input, target: { ...target, id: "other" } });
  center.dismiss({ ...target, scope: "previous" });
  assert.equal(notices[0].closed, undefined);
  center.dismiss(target);
  assert.equal(notices[0].closed, true);
  notices[0].emit("click");
  assert.deepEqual(opened, []);
  assert.equal(notices[1].closed, undefined);
});

test("dismissed, failed and cleared notices cannot open stale targets", () => {
  const { center, notices, opened, failures } = setup();
  for (const id of ["first", "second", "third"]) center.show({ ...input, target: { ...target, id } });
  notices[0].emit("close", { reason: "userCanceled" });
  notices[1].emit("failed");
  center.clear();
  assert.equal(notices[2].closed, true);
  for (const notice of notices) notice.emit("click");
  assert.deepEqual(opened, []);
  assert.equal(failures.length, 1);
});

test("unsupported platforms and immediate delivery failures retain in-app presentation", () => {
  const { center, Notification, failures } = setup();
  Notification.prototype.show = () => { throw new Error("disabled"); };
  assert.equal(center.show(input), false);
  Notification.isSupported = () => false;
  assert.equal(center.show(input), false);
  assert.equal(failures.length, 1);
});
