import type { UpdateCenterSummary, UpdateCenterTarget } from "@task-handoff/protocol/update-center";
import type { DesktopUpdateState } from "../settings/useDesktopUpdates";

export const desktopTargetId = "desktop";

export type UpdateFilter = "all" | "updates" | "attention";
export type UpdateTone = "neutral" | "available" | "active" | "success" | "error";

export function canApplyUpdate(target: UpdateCenterTarget) {
  return target.canUpdate && target.status === "available" && target.task?.state !== "active";
}

export function isUpdateSelectionCurrent(selected: UpdateCenterTarget, current?: UpdateCenterTarget) {
  return Boolean(current && canApplyUpdate(current) && current.id === selected.id
    && current.nodeId === selected.nodeId && current.instanceId === selected.instanceId && current.appId === selected.appId
    && current.channel === selected.channel && current.currentVersion === selected.currentVersion
    && current.availableVersion === selected.availableVersion);
}

export function updateTargetTone(target: UpdateCenterTarget): UpdateTone {
  if (target.task?.state === "active") return "active";
  if (target.status === "available") return "available";
  if (target.task?.state === "failed" || target.task?.state === "partial" || target.status === "error") return "error";
  if (target.status === "offline" || target.status === "unsupported" || target.status === "unknown") return "neutral";
  return "success";
}

export function matchesUpdateFilter(target: UpdateCenterTarget, filter: UpdateFilter) {
  if (filter === "updates") return canApplyUpdate(target) || target.task?.state === "active";
  if (filter === "attention") return target.task?.state === "failed" || target.task?.state === "partial"
    || target.status === "error" || target.status === "offline";
  return true;
}

export function groupUpdateTargets(targets: UpdateCenterTarget[], filter: UpdateFilter) {
  const visible = targets.filter((target) => matchesUpdateFilter(target, filter));
  return (["active", "server", "node", "app"] as const).map((id) => {
    const items = visible.filter((target) => id === "active"
      ? target.task?.state === "active"
      : target.kind === id && target.task?.state !== "active");
    const buckets = new Map<string, { id: string; owner?: string; targets: UpdateCenterTarget[] }>();
    for (const target of items) {
      // Instance identity owns the grouping; duplicate display names must stay separate.
      const key = id === "app" ? target.instanceId ?? target.id : id;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { id: key, owner: id === "app" ? target.owner || target.instanceId : undefined, targets: [] };
        buckets.set(key, bucket);
      }
      bucket.targets.push(target);
    }
    return { id, buckets: [...buckets.values()] };
  }).filter((group) => group.buckets.length);
}

export function desktopUpdateStatus(state?: DesktopUpdateState) {
  return {
    active: state?.phase === "downloading" || state?.phase === "installing",
    ready: state?.phase === "downloaded" && state.capabilities.install,
    available: state?.phase === "available" && state.capabilities.download,
    percent: state?.phase === "downloading" && state.progress && Number.isFinite(state.progress.percent)
      ? Math.round(Math.max(0, Math.min(100, state.progress.percent))) : undefined,
  };
}

export function updateStatusLabel(
  t: (key: string, values?: Record<string, string | number>) => string,
  target: UpdateCenterTarget,
) {
  const task = target.task;
  if (task?.state === "active") {
    const key = `settings.updateCenter.phases.${task.phase}`;
    const phase = t(key);
    return task.percent !== undefined ? t("settings.updateCenter.percent", { percent: task.percent })
      : phase === key ? t("settings.updateCenter.active") : phase;
  }
  if (target.status === "available") return t("settings.updateCenter.status.available");
  // A historical successful task cannot turn a currently offline target into "Updated".
  if (target.status !== "current") return t(`settings.updateCenter.status.${target.status}`);
  if (task) return t(`settings.updateCenter.task.${task.state}`);
  return t(`settings.updateCenter.status.${target.status}`);
}

export function updateIndicator(summary: UpdateCenterSummary | undefined, desktop?: DesktopUpdateState) {
  const local = desktopUpdateStatus(desktop);
  const active = (summary?.active ?? 0) + Number(local.active);
  const available = (summary?.available ?? 0) + Number(local.available || local.ready);
  const targetId = active > 0
    ? local.active ? desktopTargetId : summary?.firstActive?.id
    : local.ready ? desktopTargetId : undefined;
  return {
    active, available, targetId, local,
    percent: active === 1 ? local.active ? local.percent : summary?.firstActive?.task?.percent : undefined,
  };
}

export function updateIndicatorDisplay(
  indicator: ReturnType<typeof updateIndicator>,
  unreadAvailable: number,
) {
  return {
    visible: indicator.active > 0 || indicator.available > 0,
    dot: indicator.active === 0 && (indicator.local.ready || unreadAvailable > 0),
  };
}
