const maxActiveNotices = 64;

function createDesktopNotifications({ Notification, canPresent, open, reportFailure }) {
  const active = new Set();

  function close(notice) {
    active.delete(notice);
    try {
      notice.close();
    } catch {
      reportFailure();
    }
  }

  function clear() {
    for (const notice of active) close(notice);
  }

  function show(input) {
    const { title, body, target } = input ?? {};
    if (typeof title !== "string" || !title.trim() || title.length > 100
      || typeof body !== "string" || !body.trim() || body.length > 500
      || ![target?.scope, target?.nodeId, target?.instanceId, target?.id].every((value) => typeof value === "string" && value)
      || !Number.isSafeInteger(target.revision) || target.revision < 1
      || !canPresent(target.instanceId) || !Notification.isSupported()) return false;

    let notice;
    try {
      notice = new Notification({ title, body });
      active.add(notice);
      notice.once("close", (details) => {
        if (details?.reason !== "timedOut") active.delete(notice);
      });
      notice.once("failed", () => {
        if (active.delete(notice)) reportFailure();
      });
      notice.once("click", () => {
        if (active.delete(notice)) open(target);
      });
      notice.show();
      if (active.size > maxActiveNotices) close(active.values().next().value);
      return active.has(notice);
    } catch {
      active.delete(notice);
      reportFailure();
      return false;
    }
  }

  return { show, clear };
}

module.exports = { createDesktopNotifications };
