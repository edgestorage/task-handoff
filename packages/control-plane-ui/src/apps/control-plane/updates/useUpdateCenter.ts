import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from "vue";
import {
  UPDATE_CENTER_DISABLED,
  UpdateCenterChangedSchema,
  type UpdateCenterSummary,
  type UpdateCenterTarget,
} from "@task-handoff/protocol/update-center";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";

function statusCode(error: unknown) {
  if (!error || typeof error !== "object") return undefined;
  return (error as { status?: number; statusCode?: number }).status ?? (error as { statusCode?: number }).statusCode;
}

export function useUpdateCenter(scope: Ref<string | undefined>, api = sharedControlPlaneClient.updateCenter) {
  const summary = shallowRef<UpdateCenterSummary>();
  const targets = shallowRef<UpdateCenterTarget[]>([]);
  const next = ref<string>();
  const supported = ref<boolean>();
  const disabled = ref(false);
  const open = ref(false);
  const syncing = ref(true);
  const checking = ref(false);
  const error = shallowRef<unknown>();
  const focusId = ref<string>();
  const loading = ref(false);
  let connected = false;
  let changed = false;
  const seenEvents = new Map<string, { streamId: string; revision: number }>();
  let initialPage = false;
  let more = false;
  let running: AbortController | undefined;
  let openGeneration = 0;
  let authGeneration = 0;

  function reconcileTargets(upserts: UpdateCenterTarget[], removals: string[] = []) {
    const rows = new Map(targets.value.map((row) => [row.id, row]));
    for (const id of removals) rows.delete(id);
    for (const item of upserts) {
      if (rows.has(item.id) || focusId.value === item.id || next.value === undefined || item.id <= next.value) rows.set(item.id, item);
    }
    targets.value = [...rows.values()];
  }

  async function pump() {
    if (!connected || !scope.value || running || supported.value === false) return;
    const request = new AbortController();
    running = request;
    const signal = request.signal;
    loading.value = open.value;
    try {
      for (;;) {
        if (signal.aborted) return;
        const hasChanges = changed;
        changed = false;
        if (syncing.value || !summary.value || (!open.value && hasChanges)) {
          const recovering = syncing.value || !summary.value;
          const latest = await api.summary(signal);
          if (signal.aborted) return;
          summary.value = latest;
          supported.value = true;
          syncing.value = false;
          if (recovering && open.value) initialPage = true;
        }
        if (open.value && (initialPage || more)) {
          const after = initialPage ? undefined : next.value;
          const generation = openGeneration;
          initialPage = false;
          more = false;
          const page = await api.page(after, after ? undefined : focusId.value, signal);
          if (signal.aborted) return;
          if (open.value && generation === openGeneration) {
            if (page.streamId !== summary.value.streamId || page.revision < summary.value.revision) {
              syncing.value = true;
              targets.value = [];
              continue;
            }
            if (!after) targets.value = [];
            next.value = page.next;
            reconcileTargets(page.focused ? [...page.items, page.focused] : page.items);
            changed ||= page.revision > summary.value.revision;
          }
        }
        if (open.value && (hasChanges || changed) && !initialPage) {
          const generation = openGeneration;
          changed = false;
          const result = await api.delta(summary.value, signal);
          if (signal.aborted) return;
          if (result.kind === "reset") {
            syncing.value = true;
            if (result.streamId !== summary.value.streamId) { targets.value = []; next.value = undefined; }
            continue;
          }
          if (result.streamId === summary.value.streamId && result.revision >= summary.value.revision) {
            summary.value = result.summary;
            if (open.value && generation === openGeneration) reconcileTargets(result.items, result.removed);
          }
        }
        if (!changed && !initialPage && !more) break;
      }
      error.value = undefined;
    } catch (cause) {
      if (signal.aborted) return;
      if (statusCode(cause) === 404 || statusCode(cause) === 403 || statusCode(cause) === 401) {
        supported.value = false;
        disabled.value = !!cause && typeof cause === "object" && "code" in cause && cause.code === UPDATE_CENTER_DISABLED;
        summary.value = undefined;
        targets.value = [];
        next.value = undefined;
        if (disabled.value || statusCode(cause) !== 404) open.value = false;
      } else error.value = cause;
      syncing.value = true;
    } finally {
      if (running === request) {
        running = undefined;
        loading.value = false;
      }
    }
  }

  function disconnect(authorizationLost = false) {
    connected = false;
    running?.abort();
    running = undefined;
    loading.value = false;
    syncing.value = true;
    changed = false;
    seenEvents.clear();
    if (authorizationLost) clear();
  }

  function clear() {
    authGeneration++;
    openGeneration++;
    running?.abort();
    running = undefined;
    summary.value = undefined;
    targets.value = [];
    next.value = undefined;
    supported.value = undefined;
    disabled.value = false;
    error.value = undefined;
    changed = false;
    initialPage = false;
    more = false;
    loading.value = false;
    checking.value = false;
    seenEvents.clear();
    open.value = false;
    focusId.value = undefined;
    syncing.value = true;
  }

  watch(scope, () => { clear(); void pump(); }, { flush: "sync" });
  onScopeDispose(() => disconnect(true));

  function recover() {
    connected = true;
    syncing.value = true;
    if (supported.value === false) supported.value = undefined;
    void pump();
  }

  function applyEvent(input: unknown) {
    const parsed = UpdateCenterChangedSchema.safeParse(input);
    if (!parsed.success || !connected || !scope.value) return;
    const previous = seenEvents.get(parsed.data.targetId);
    if (previous?.streamId === parsed.data.streamId && previous.revision >= parsed.data.revision) return;
    seenEvents.set(parsed.data.targetId, parsed.data);
    if (seenEvents.size > 2048) seenEvents.delete(seenEvents.keys().next().value!);
    changed = true;
    void pump();
  }

  function show(targetId?: string) {
    if (!scope.value || disabled.value) return;
    openGeneration++;
    focusId.value = targetId;
    open.value = true;
    initialPage = true;
    void pump();
  }

  function retry() {
    void pump();
  }

  function setOpen(value: boolean) {
    if (value) show();
    else {
      openGeneration++;
      open.value = false;
      initialPage = false;
      more = false;
    }
  }

  function loadMore() {
    if (!next.value) return;
    more = true;
    void pump();
  }

  async function check() {
    if (checking.value || syncing.value || !summary.value?.canCheck) return;
    const generation = authGeneration;
    checking.value = true;
    try {
      await api.check();
    } finally {
      if (generation === authGeneration) checking.value = false;
    }
  }

  return { summary, targets, open, syncing, checking, supported, disabled, focusId, error, loading, show, setOpen, loadMore, check, retry,
    hasMore: computed(() => next.value !== undefined), recover, applyEvent, disconnect };
}
