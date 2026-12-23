import { readonly, ref } from "vue";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = Exclude<ThemePreference, "system">;
export const COLOR_THEME_IDS = ["graphite", "ink"] as const;
export type ColorTheme = (typeof COLOR_THEME_IDS)[number];

const THEME_STORAGE_KEY = "task-handoff.theme";
const COLOR_THEME_STORAGE_KEY = "task-handoff.color-theme";
const DEFAULT_THEME: ThemePreference = "system";
const DEFAULT_COLOR_THEME: ColorTheme = "graphite";
const selectedThemePreference = ref<ThemePreference>(DEFAULT_THEME);
const appliedTheme = ref<ResolvedTheme>("dark");
const appliedColorTheme = ref<ColorTheme>(DEFAULT_COLOR_THEME);
let themeSyncInitialized = false;

export function useSelectedThemePreference() {
  return readonly(selectedThemePreference);
}

// Renderers that bake colors into SVG/canvas must consume the same applied
// preference as CSS, including changes received from another window.
export function useThemePreference() {
  return readonly(appliedTheme);
}

export function useColorTheme() {
  return readonly(appliedColorTheme);
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

function isColorTheme(value: unknown): value is ColorTheme {
  return typeof value === "string" && (COLOR_THEME_IDS as readonly string[]).includes(value);
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveThemePreference(theme: ThemePreference): ResolvedTheme {
  return theme === "system" ? getSystemTheme() : theme;
}

export function getThemePreference(): ThemePreference {
  if (typeof window === "undefined") {
    return DEFAULT_THEME;
  }
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function getColorTheme(): ColorTheme {
  if (typeof window === "undefined") {
    return DEFAULT_COLOR_THEME;
  }
  try {
    const stored = window.localStorage.getItem(COLOR_THEME_STORAGE_KEY);
    return isColorTheme(stored) ? stored : DEFAULT_COLOR_THEME;
  } catch {
    return DEFAULT_COLOR_THEME;
  }
}

export function applyThemePreference(theme: ThemePreference) {
  const resolvedTheme = resolveThemePreference(theme);
  document.documentElement.dataset.theme = resolvedTheme;
  document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  appliedTheme.value = resolvedTheme;
  selectedThemePreference.value = theme;
  const desktopBridge = (window as Window & {
    taskHandoffDesktop?: { setWindowChromeTheme?: (theme: ThemePreference) => Promise<{ ok: boolean }> };
  }).taskHandoffDesktop;
  // The renderer needs the resolved colors, while Electron needs the source
  // preference so "system" can continue following OS changes in native chrome.
  void desktopBridge?.setWindowChromeTheme?.(theme);
}

export function saveThemePreference(theme: ThemePreference) {
  applyThemePreference(theme);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable in restricted browser contexts; the live theme still applies.
  }
}

export function applyColorTheme(theme: ColorTheme) {
  document.documentElement.dataset.colorTheme = theme;
  appliedColorTheme.value = theme;
}

export function saveColorTheme(theme: ColorTheme) {
  applyColorTheme(theme);
  try {
    window.localStorage.setItem(COLOR_THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable in restricted browser contexts; the live theme still applies.
  }
}

export function initializeThemePreference() {
  applyThemePreference(getThemePreference());
  applyColorTheme(getColorTheme());
  if (themeSyncInitialized || typeof window === "undefined") return;
  themeSyncInitialized = true;
  window.addEventListener("storage", (event) => {
    if (event.key === COLOR_THEME_STORAGE_KEY) {
      if (event.newValue === null) {
        applyColorTheme(DEFAULT_COLOR_THEME);
        return;
      }
      if (isColorTheme(event.newValue)) applyColorTheme(event.newValue);
      return;
    }
    if (event.key !== THEME_STORAGE_KEY) return;
    if (event.newValue === null) {
      applyThemePreference(DEFAULT_THEME);
      return;
    }
    if (isThemePreference(event.newValue)) applyThemePreference(event.newValue);
  });
  if (typeof window.matchMedia === "function") {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (selectedThemePreference.value === "system") applyThemePreference("system");
    });
  }
}
