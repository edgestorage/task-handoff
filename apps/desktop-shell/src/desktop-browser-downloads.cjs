const path = require("node:path");

const RECENT_LIMIT = 30;

class DesktopBrowserDownloads {
  constructor(onChange) {
    this.onChange = onChange;
    this.revision = 0;
    this.unreadRevision = 0;
    this.records = new Map();
    this.finishedGuids = [];
  }

  snapshot() {
    return { revision: this.revision, unreadRevision: this.unreadRevision, items: Array.from(this.records.values(), record => record.view).reverse() };
  }

  track(guid, item, savePath, filename, onProgress) {
    const record = { item, savePath };
    this.records.set(guid, record);
    const publish = (state) => {
      if (!record.item) return;
      const active = state === "progressing" || state === "paused";
      const view = {
        guid, filename, state,
        totalBytes: Math.max(0, item.getTotalBytes()),
        receivedBytes: Math.max(0, item.getReceivedBytes()),
        bytesPerSecond: state === "progressing" ? Math.max(0, item.getCurrentBytesPerSecond?.() || 0) : 0,
      };
      record.view = view;
      let removedGuid;
      if (!active) {
        record.item = undefined;
        this.finishedGuids.push(guid);
        if (this.finishedGuids.length > RECENT_LIMIT) {
          removedGuid = this.finishedGuids.shift();
          this.records.delete(removedGuid);
        }
      }
      const revision = ++this.revision;
      if (state === "completed") this.unreadRevision = revision;
      this.onChange({ revision, unreadRevision: this.unreadRevision, item: view, removedGuid });
    };
    record.refresh = () => publish(item.isPaused?.() ? "paused" : "progressing");
    item.on("updated", (_event, state) => {
      if (state === "interrupted") publish("paused");
      else record.refresh();
      onProgress(record.view);
    });
    item.once("done", (_event, state) => {
      publish(state);
      record.refresh = undefined;
      onProgress(record.view);
    });
    record.refresh();
  }

  cancel(guid) {
    this.records.get(guid)?.item?.cancel();
  }

  async act(action, target, shell, downloadsFolder) {
    if (action === "markRead") {
      if (this.unreadRevision && this.unreadRevision === target) {
        this.unreadRevision = 0;
        this.onChange({ revision: ++this.revision, unreadRevision: 0 });
      }
      return true;
    }
    if (action === "folder") return !(await shell.openPath(downloadsFolder));
    const record = this.records.get(target);
    if (!record) return false;
    if (action === "reveal") {
      if (record.view.state !== "completed") return !(await shell.openPath(path.dirname(record.savePath)));
      shell.showItemInFolder(record.savePath);
      return true;
    }
    if (!record.item) return false;
    if (action === "cancel") record.item.cancel();
    else if (action === "pause" || action === "resume") {
      if (action === "pause") record.item.pause();
      else record.item.resume();
      record.refresh?.();
    } else return false;
    return true;
  }

  dispose() {
    for (const record of this.records.values()) {
      try { record.item?.cancel(); } catch { /* Already finished. */ }
    }
    this.records.clear();
    this.finishedGuids.length = 0;
  }
}

module.exports = { DesktopBrowserDownloads };
