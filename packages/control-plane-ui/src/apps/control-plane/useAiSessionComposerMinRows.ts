import { computed, shallowRef } from "vue";

export const AI_SESSION_COMPOSER_MIN_ROWS = 1;
export const AI_SESSION_COMPOSER_DEFAULT_ROWS = 2;
export const AI_SESSION_COMPOSER_MAX_ROWS = 4;
export const AI_SESSION_COMPOSER_MIN_ROWS_STORAGE_KEY = "task-handoff.control-plane.ai-session-composer-min-rows";
export const AI_SESSION_FLOATING_COMPOSER_MIN_ROWS_STORAGE_KEY = "task-handoff.control-plane.ai-session-floating-composer-min-rows";

const COMPACT_STEP = 0;
const inlinePreference = {
  key: AI_SESSION_COMPOSER_MIN_ROWS_STORAGE_KEY,
  step: shallowRef(AI_SESSION_COMPOSER_DEFAULT_ROWS),
  minStep: AI_SESSION_COMPOSER_MIN_ROWS,
  read: sanitizeAiSessionComposerMinRows,
  write: String,
};
const floatingPreference = {
  key: AI_SESSION_FLOATING_COMPOSER_MIN_ROWS_STORAGE_KEY,
  step: shallowRef(COMPACT_STEP),
  minStep: COMPACT_STEP,
  read(value: string | null) {
    // The first floating composer stored the compact bar as "1".
    if (value === "compact" || value === "1") return COMPACT_STEP;
    return sanitizeAiSessionComposerMinRows(value?.startsWith("rows:") ? value.slice(5) : value, COMPACT_STEP);
  },
  write: (step: number) => step === COMPACT_STEP ? "compact" : `rows:${step}`,
};
const preferences = [inlinePreference, floatingPreference];
let initialized = false;

export function sanitizeAiSessionComposerMinRows(value: unknown, fallback = AI_SESSION_COMPOSER_DEFAULT_ROWS) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(AI_SESSION_COMPOSER_MAX_ROWS, Math.max(AI_SESSION_COMPOSER_MIN_ROWS, Math.round(parsed)));
}

function initializeComposerMinRows() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  for (const { key, step, read } of preferences) {
    try {
      step.value = read(window.localStorage?.getItem(key));
    } catch {
      // Restricted browser contexts can still use the in-memory preference.
    }
  }
  window.addEventListener("storage", (event) => {
    for (const { key, step, read } of preferences) {
      if (event.key === key || event.key === null) step.value = read(event.newValue);
    }
  });
}

export function useAiSessionComposerMinRows(isFloating: () => boolean = () => false) {
  initializeComposerMinRows();
  const preference = computed(() => isFloating() ? floatingPreference : inlinePreference);
  const minHeightStep = computed(() => preference.value.minStep);
  const heightStep = computed(() => preference.value.step.value);
  const composerMinRows = computed(() => Math.max(AI_SESSION_COMPOSER_MIN_ROWS, heightStep.value));
  const compact = computed(() => heightStep.value === COMPACT_STEP);

  function setHeightStep(value: number) {
    if (!Number.isFinite(value)) return false;
    const { key, step, minStep, write } = preference.value;
    const next = Math.min(AI_SESSION_COMPOSER_MAX_ROWS, Math.max(minStep, Math.round(value)));
    if (next === step.value) return false;
    step.value = next;
    try {
      window.localStorage?.setItem(key, write(next));
    } catch {
      // The current window can still apply the preference without persistence.
    }
    return true;
  }

  return { composerMinRows, compact, heightStep, minHeightStep, setHeightStep };
}
