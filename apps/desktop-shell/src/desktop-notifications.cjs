const maxActiveNotices = 64;

function createNotificationPresentation({ focusedWindow, mainWindow }) {
  const viewedSessions = new WeakMap();

  function setViewedSessions(sender, keys) {
    if (!Array.isArray(keys) || !keys.every(key => typeof key === "string")) return;
    if (keys.length) viewedSessions.set(sender, new Set(keys));
    else viewedSessions.delete(sender);
  }

  function canPresent({ whenAway }) {
    const focused = focusedWindow();
    if (!focused) return true;
    if (typeof whenAway?.viewed !== "boolean") return false;
    if (focused === mainWindow()) return !whenAway.viewed;
    return !viewedSessions.get(focused.webContents)?.has(whenAway.completionKey);
  }

  return { canPresent, setViewedSessions };
}

function createDesktopNotifications({ Notification, canPresent, open, reportFailure }) {
  const active = new Map();

  function close(notice) {
    active.delete(notice);
    try {
      notice.close();
    } catch {
      reportFailure();
    }
  }

  function clear() {
    for (const notice of active.keys()) close(notice);
  }

  function dismiss(target) {
    for (const [notice, current] of active) {
      if (current.scope === target?.scope && current.nodeId === target.nodeId && current.instanceId === target.instanceId
        && current.id === target.id && current.revision === target.revision) close(notice);
    }
  }

  function show(input) {
    const { title, body, target } = input ?? {};
    if (typeof title !== "string" || !title.trim() || title.length > 100
      || typeof body !== "string" || !body.trim() || body.length > 500
      || ![target?.scope, target?.nodeId, target?.instanceId, target?.id].every((value) => typeof value === "string" && value)
      || !Number.isSafeInteger(target.revision) || target.revision < 1
      || !canPresent(input) || !Notification.isSupported()) return false;

    let notice;
    try {
      notice = new Notification({ title, body });
      active.set(notice, target);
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
      if (active.size > maxActiveNotices) close(active.keys().next().value);
      return active.has(notice);
    } catch {
      active.delete(notice);
      reportFailure();
      return false;
    }
  }

  return { show, dismiss, clear };
}

module.exports = { createDesktopNotifications, createNotificationPresentation };
