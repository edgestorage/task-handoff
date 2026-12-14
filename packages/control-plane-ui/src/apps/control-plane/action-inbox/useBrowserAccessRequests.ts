import { onBeforeUnmount, onMounted, ref, shallowReactive, watch, type InjectionKey } from "vue";
import type { EmbeddedBrowserAccessRequestView, EmbeddedBrowserAccessView } from "@task-handoff/protocol/embedded-browser-control";
import {
  denyBrowserControlAccessRequest,
  getBrowserControlAccess,
  grantBrowserControlAccess,
} from "../../../api/browserControl";
import { ensureDesktopBrowserAgentControl, logDesktopBrowserDiagnostic } from "../../../lib/desktopBridge";
import {
  BROWSER_ACCESS_REQUEST_CHANGED_EVENT,
  BROWSER_ACCESS_CHANGED_EVENT,
  BROWSER_CDP_SOURCE_ENSURE_REQUESTED_EVENT,
  type BrowserCreationEventDetail,
} from "../instance-detail/browserCreationEvents";
import {
  browserAccessRecoveryKey,
  isBrowserAccessRequestEligible,
  type BrowserAccessRequestInstance,
} from "./browserAccessRecovery";

export type { BrowserAccessRequestInstance } from "./browserAccessRecovery";
export const browserAccessKey: InjectionKey<ReturnType<typeof useBrowserAccessRequests>> = Symbol("browserAccess");

export type BrowserAccessRequestItem = {
  type: "browser-access-request";
  key: string;
  instanceId: string;
  instanceName: string;
  request: EmbeddedBrowserAccessRequestView;
  sessionTitle?: string;
};

export function useBrowserAccessRequests(
  instances: () => readonly BrowserAccessRequestInstance[],
  enabled: () => boolean = () => true,
  options: { currentControlPlaneId?: () => string | undefined; automatic?: () => boolean } = {},
) {
  const snapshots = shallowReactive(new Map<string, EmbeddedBrowserAccessView | null>());
  const items = ref<BrowserAccessRequestItem[]>([]);
  const requestEpochs = new Map<string, number>();
  const inFlight = new Map<string, Promise<void>>();
  const autoApprovalAttempts = new Set<string>();
  const deniedRequestRefs = new Set<string>();
  let recoveryEpoch = 0;

  function itemFor(instance: BrowserAccessRequestInstance, request: EmbeddedBrowserAccessRequestView | undefined) {
    if (!request) return undefined;
    return {
      type: "browser-access-request" as const,
      key: `browser-access-request:${instance.id}:${request.requestRef}`,
      instanceId: instance.id,
      instanceName: instance.name,
      request,
    };
  }

  async function maybeAutoApprove(instance: BrowserAccessRequestInstance, item: BrowserAccessRequestItem) {
    const expected = item.request.expectedControlPlaneId;
    const current = options.currentControlPlaneId?.();
    if (!expected || !current || expected !== current || options.automatic?.() === false || deniedRequestRefs.has(item.request.requestRef)) return;
    const attemptKey = `${item.request.requestRef}:${item.request.revision}`;
    if (autoApprovalAttempts.has(attemptKey)) return;
    autoApprovalAttempts.add(attemptKey);
    logDesktopBrowserDiagnostic(`browser access auto approval ensure start request=${item.request.requestRef}`, instance.id);
    try {
      // The request can only be satisfied when this desktop actually exposes a
      // CDP-capable embedded browser for the instance. If registration fails,
      // leave the request in the inbox for explicit human approval.
      const control = await ensureDesktopBrowserAgentControl(instance.id);
      logDesktopBrowserDiagnostic(
        `browser access auto approval ensure result ok=${control.ok} code=${control.code || ""} ready=${control.ready === undefined ? "" : control.ready}`,
        instance.id,
      );
      if (
        !control.ok
        || options.automatic?.() === false
        || !enabled()
        || options.currentControlPlaneId?.() !== expected
        || deniedRequestRefs.has(item.request.requestRef)
      ) return;
      await grantBrowserControlAccess(instance.id, {
        requestRef: item.request.requestRef,
        expectedRevision: item.request.revision,
      });
      logDesktopBrowserDiagnostic(`browser access auto approval granted request=${item.request.requestRef}`, instance.id);
      if (enabled()) await refreshInstance(instance, { force: true });
    } catch {
      // Keep the pending card. A failed automatic attempt must not hide the
      // manual approval path or keep retrying against a stale revision.
    }
  }

  async function refreshInstance(instance: BrowserAccessRequestInstance, options: { force?: boolean } = {}) {
    if (!enabled() || !isBrowserAccessRequestEligible(instance)) return;
    const existing = inFlight.get(instance.id);
    if (existing) {
      if (!options.force) return existing;
      await existing;
      const replacement = inFlight.get(instance.id);
      if (replacement) return replacement;
    }
    const epoch = (requestEpochs.get(instance.id) ?? 0) + 1;
    requestEpochs.set(instance.id, epoch);
    const request = (async () => {
      try {
        const access = await getBrowserControlAccess(instance.id);
        if (!enabled() || requestEpochs.get(instance.id) !== epoch) return;
        snapshots.set(instance.id, access);
        const item = itemFor(instance, access.pendingRequest);
        items.value = [
          ...items.value.filter((entry) => entry.instanceId !== instance.id),
          ...(item ? [item] : []),
        ];
        if (item) void maybeAutoApprove(instance, item);
      } catch {
        if (requestEpochs.get(instance.id) !== epoch) return;
        snapshots.set(instance.id, null);
        items.value = items.value.filter(entry => entry.instanceId !== instance.id);
      }
    })();
    inFlight.set(instance.id, request);
    void request.finally(() => {
      if (inFlight.get(instance.id) === request) inFlight.delete(instance.id);
    });
    return request;
  }

  async function recover() {
    if (!enabled()) {
      snapshots.clear();
      items.value = [];
      return;
    }
    const epoch = ++recoveryEpoch;
    const targets = instances().filter(isBrowserAccessRequestEligible);
    await Promise.allSettled(targets.map((instance) => refreshInstance(instance)));
    if (epoch !== recoveryEpoch) return;
    const known = new Set(targets.map((instance) => instance.id));
    for (const id of snapshots.keys()) if (!known.has(id)) snapshots.delete(id);
    items.value = items.value.filter((item) => known.has(item.instanceId));
  }

  function handleEvent(event: Event) {
    const detail = (event as CustomEvent<BrowserCreationEventDetail>).detail;
    if (!detail?.instanceId) {
      void recover();
      return;
    }
    const instance = instances().find((entry) => entry.id === detail.instanceId);
    if (instance) void refreshInstance(instance, { force: true });
  }

  function handleCdpSourceEnsureRequested(event: Event) {
    const detail = (event as CustomEvent<BrowserCreationEventDetail>).detail;
    if (!detail?.instanceId) return;
    const instance = instances().find((entry) => entry.id === detail.instanceId);
    if (!instance || !isBrowserAccessRequestEligible(instance)) return;
    logDesktopBrowserDiagnostic("browser cdp access source ensure requested", instance.id);
    void ensureDesktopBrowserAgentControl(instance.id).then((control) => {
      logDesktopBrowserDiagnostic(
        `browser cdp access source ensure result ok=${control.ok} code=${control.code || ""} ready=${control.ready === undefined ? "" : control.ready}`,
        instance.id,
      );
    }).catch((error) => {
      logDesktopBrowserDiagnostic(
        `browser cdp access source ensure failed error=${error instanceof Error ? error.message : String(error)}`,
        instance.id,
      );
    });
  }

  async function approve(item: BrowserAccessRequestItem) {
    // Approval wakes the Agent immediately. Register the local desktop source
    // first so the issued CDP token cannot race a source that does not exist.
    // Web-only panels have no desktop bridge; they must still be able to approve.
    logDesktopBrowserDiagnostic(`browser access manual approval ensure start request=${item.request.requestRef}`, item.instanceId);
    await ensureDesktopBrowserAgentControl(item.instanceId).then((control) => {
      logDesktopBrowserDiagnostic(
        `browser access manual approval ensure result ok=${control.ok} code=${control.code || ""} ready=${control.ready === undefined ? "" : control.ready}`,
        item.instanceId,
      );
    }).catch((error) => {
      logDesktopBrowserDiagnostic(
        `browser access manual approval ensure failed error=${error instanceof Error ? error.message : String(error)}`,
        item.instanceId,
      );
    });
    await grantBrowserControlAccess(item.instanceId, {
      requestRef: item.request.requestRef,
      expectedRevision: item.request.revision,
    });
    const instance = instances().find((entry) => entry.id === item.instanceId);
    if (instance) await refreshInstance(instance, { force: true });
    else items.value = items.value.filter((entry) => entry.key !== item.key);
  }

  async function deny(item: BrowserAccessRequestItem) {
    deniedRequestRefs.add(item.request.requestRef);
    await denyBrowserControlAccessRequest(item.instanceId, item.request.requestRef, item.request.revision);
    const instance = instances().find((entry) => entry.id === item.instanceId);
    if (instance) await refreshInstance(instance, { force: true });
    else items.value = items.value.filter((entry) => entry.key !== item.key);
  }

  onMounted(() => {
    window.addEventListener(BROWSER_ACCESS_CHANGED_EVENT, handleEvent);
    window.addEventListener(BROWSER_ACCESS_REQUEST_CHANGED_EVENT, handleEvent);
    window.addEventListener(BROWSER_CDP_SOURCE_ENSURE_REQUESTED_EVENT, handleCdpSourceEnsureRequested);
    void recover();
  });
  onBeforeUnmount(() => {
    window.removeEventListener(BROWSER_ACCESS_CHANGED_EVENT, handleEvent);
    window.removeEventListener(BROWSER_ACCESS_REQUEST_CHANGED_EVENT, handleEvent);
    window.removeEventListener(BROWSER_CDP_SOURCE_ENSURE_REQUESTED_EVENT, handleCdpSourceEnsureRequested);
  });
  watch(
    () => browserAccessRecoveryKey(instances(), enabled()),
    () => void recover(),
  );
  watch(
    [() => options.currentControlPlaneId?.(), () => options.automatic?.()],
    ([controlPlaneId]) => {
      if (controlPlaneId) void recover();
    },
  );
  watch(items, (current) => {
    const pendingRequestRefs = new Set(current.map((item) => item.request.requestRef));
    const pendingAttempts = new Set(current.map((item) => `${item.request.requestRef}:${item.request.revision}`));
    for (const requestRef of deniedRequestRefs) {
      if (!pendingRequestRefs.has(requestRef)) deniedRequestRefs.delete(requestRef);
    }
    for (const attemptKey of autoApprovalAttempts) {
      if (!pendingAttempts.has(attemptKey)) autoApprovalAttempts.delete(attemptKey);
    }
  }, { immediate: true });

  return { items, snapshots, recover, refreshInstance, approve, deny };
}
