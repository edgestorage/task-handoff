import { inject, onBeforeUnmount, onMounted, shallowRef, watch, type InjectionKey, type Ref } from "vue";
import { createDoubleShiftGesture } from "../../../../../shared/workbench-search-gesture.mjs";
import type { RepositorySessionTarget } from "../../api/repository";

export type SearchCategory = "all" | "sessions" | "actions" | "files";
export type SearchResult = { id: string; title: string; detail?: string; run: () => void };
export type SearchGroup = { category: Exclude<SearchCategory, "all"> | "history"; title: string; items: SearchResult[] };
export const workbenchHistoryTarget = Symbol("workbench-history-target") as InjectionKey<Ref<{ instanceId: string; sessionId: string; turnId: string; archived: boolean } | undefined>>;
export const newWorkbenchSession = Symbol("new-workbench-session") as InjectionKey<Ref<{ instanceId: string } | undefined>>;
export const workbenchOpenFiles = Symbol("workbench-open-files") as InjectionKey<Set<() => { target: RepositorySessionTarget; files: string[] }>>;

export function createWorkbenchHighlightIntent() {
  let pending = false;
  return {
    request() {
      pending = true;
    },
    reset() {
      pending = false;
    },
    consume(hasResults: boolean) {
      if (!pending || !hasResults) return false;
      pending = false;
      return true;
    },
  };
}

export function useWorkbenchOpenFiles(read: () => { target: RepositorySessionTarget; files: string[] }) {
  const readers = inject(workbenchOpenFiles, undefined);
  onMounted(() => readers?.add(read));
  onBeforeUnmount(() => readers?.delete(read));
}

export function useWorkbenchFileSearch<Result>(
  input: () => { key: string; search: (query: string, signal: AbortSignal) => Promise<Result>; query: string } | undefined,
) {
  const results = shallowRef<{ phase: "idle" | "loading" | "failed" } | { phase: "ready"; value: Result }>({ phase: "idle" });
  watch(() => {
    const request = input();
    return request ? JSON.stringify([request.key, request.query]) : undefined;
  }, (_signature, _previous, onCleanup) => {
    const request = input();
    results.value = { phase: request ? "loading" : "idle" };
    if (!request) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const value = await request.search(request.query, controller.signal);
        if (!controller.signal.aborted) results.value = { phase: "ready", value };
      } catch {
        if (!controller.signal.aborted) results.value = { phase: "failed" };
      }
    }, 160);
    onCleanup(() => { clearTimeout(timer); controller.abort(); });
  }, { flush: "sync" });
  return results;
}

export function useWorkbenchSearchShortcut(open: () => void, blocked: () => boolean) {
  const gesture = createDoubleShiftGesture();
  let composing = false;
  const controller = new AbortController();

  function receive(event: KeyboardEvent) {
    if (!event.isTrusted) return;
    if (gesture.input({
      type: event.type === "keydown" ? "down" : "up",
      key: event.key,
      code: event.code,
      repeat: event.repeat,
      blocked: blocked() || composing || event.isComposing || event.ctrlKey || event.altKey || event.metaKey,
      now: event.timeStamp,
    })) open();
  }

  onMounted(() => {
    const options = { capture: true, signal: controller.signal };
    window.addEventListener("keydown", receive, options);
    window.addEventListener("keyup", receive, options);
    for (const type of ["focusin", "pointerdown", "pagehide"]) {
      window.addEventListener(type, gesture.reset, options);
    }
    window.addEventListener("blur", () => { composing = false; gesture.reset(); }, { signal: controller.signal });
    window.addEventListener("compositionstart", () => { composing = true; gesture.reset(); }, options);
    window.addEventListener("compositionend", () => { composing = false; gesture.reset(); }, options);
    document.addEventListener("visibilitychange", () => { composing = false; gesture.reset(); }, options);
  });
  onBeforeUnmount(() => controller.abort());
  return gesture.reset;
}
