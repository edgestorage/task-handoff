import { shallowRef } from "vue";

export type HeaderDensity = "compact" | "normal";
export type WindowChromeDensity = HeaderDensity | "compact-window";
export type MainWindowStyle = "standard" | "compact";

const HEADER_DENSITY_STORAGE_KEY = "task-handoff.control-plane.header-density";
const MAIN_WINDOW_STYLE_STORAGE_KEY = "task-handoff.control-plane.main-window-style";
const headerDensity = shallowRef<HeaderDensity>("compact");
const mainWindowStyle = shallowRef<MainWindowStyle>("standard");
let initialized = false;

function isHeaderDensity(value: string | null): value is HeaderDensity {
  return value === "compact" || value === "normal";
}

function isMainWindowStyle(value: string | null): value is MainWindowStyle {
  return value === "standard" || value === "compact";
}

function initializeHeaderDensity() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  try {
    const stored = window.localStorage?.getItem(HEADER_DENSITY_STORAGE_KEY);
    if (isHeaderDensity(stored)) headerDensity.value = stored;
    const storedWindowStyle = window.localStorage?.getItem(MAIN_WINDOW_STYLE_STORAGE_KEY);
    if (isMainWindowStyle(storedWindowStyle)) mainWindowStyle.value = storedWindowStyle;
  } catch {
    // Storage can be unavailable in restricted browser contexts; keep the live default.
  }
  window.addEventListener("storage", (event) => {
    if (event.key === HEADER_DENSITY_STORAGE_KEY && isHeaderDensity(event.newValue)) {
      headerDensity.value = event.newValue;
    }
    if (event.key === MAIN_WINDOW_STYLE_STORAGE_KEY) {
      mainWindowStyle.value = isMainWindowStyle(event.newValue) ? event.newValue : "standard";
    }
  });
}

export function useWorkbenchLayoutPreferences() {
  initializeHeaderDensity();

  function setHeaderDensity(value: HeaderDensity) {
    headerDensity.value = value;
    try {
      window.localStorage?.setItem(HEADER_DENSITY_STORAGE_KEY, value);
    } catch {
      // The current window can still apply the preference without persistence.
    }
  }

  function setMainWindowStyle(value: MainWindowStyle) {
    mainWindowStyle.value = value;
    try {
      window.localStorage?.setItem(MAIN_WINDOW_STYLE_STORAGE_KEY, value);
    } catch {
      // The current window can still apply the preference without persistence.
    }
  }

  return { headerDensity, setHeaderDensity, mainWindowStyle, setMainWindowStyle };
}
