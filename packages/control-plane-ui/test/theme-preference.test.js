import assert from "node:assert/strict";
import test from "node:test";
import { watchSyncEffect } from "vue";
import { initializeThemePreference, saveColorTheme, saveInlineCodeStyle, saveThemePreference, useColorTheme, useInlineCodeStyle, useSelectedThemePreference, useThemePreference } from "../src/utils/theme.ts";

test("theme consumers follow the resolved DOM theme on startup, settings changes, system changes, and window sync", (t) => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const classes = new Set();
  const storage = new Map([
    ["task-handoff.theme", "light"],
    ["task-handoff.color-theme", "ink"],
  ]);
  let onStorage;
  let onSystemThemeChange;
  let systemDark = true;
  globalThis.document = {
    documentElement: {
      dataset: {},
      classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) },
    },
  };
  globalThis.window = {
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    addEventListener: (event, listener) => { if (event === "storage") onStorage = listener; },
    matchMedia: (query) => ({
      get matches() { return query === "(prefers-color-scheme: dark)" && systemDark; },
      addEventListener: (event, listener) => { if (event === "change") onSystemThemeChange = listener; },
    }),
  };
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });

  const selectedTheme = useSelectedThemePreference();
  const theme = useThemePreference();
  const colorTheme = useColorTheme();
  const inlineCodeStyle = useInlineCodeStyle();
  const inlineCodeKey = "task-handoff.markdown-inline-code-style";
  initializeThemePreference();
  assert.equal(inlineCodeStyle.value, "background");
  assert.equal(document.documentElement.dataset.inlineCodeStyle, "background");
  saveInlineCodeStyle("highlight");
  saveInlineCodeStyle("");
  assert.equal(storage.get(inlineCodeKey), "highlight");
  assert.equal(inlineCodeStyle.value, "highlight");
  assert.equal(document.documentElement.dataset.inlineCodeStyle, "highlight");
  onStorage({ key: inlineCodeKey, newValue: null });
  assert.equal(inlineCodeStyle.value, "background");
  initializeThemePreference();
  assert.equal(inlineCodeStyle.value, "highlight");
  onStorage({ key: inlineCodeKey, newValue: "invalid" });
  assert.equal(document.documentElement.dataset.inlineCodeStyle, "background");
  onStorage({ key: inlineCodeKey, newValue: "highlight" });
  assert.equal(inlineCodeStyle.value, "highlight");
  saveInlineCodeStyle("background");
  assert.equal(storage.get(inlineCodeKey), "background");
  assert.equal(selectedTheme.value, "light");
  assert.equal(theme.value, "light");
  assert.equal(colorTheme.value, "ink");
  assert.equal(document.documentElement.dataset.colorTheme, "ink");
  const modeChanges = [];
  const selectedModeChanges = [];
  const colorChanges = [];
  const stopSelectedMode = watchSyncEffect(() => selectedModeChanges.push(selectedTheme.value));
  const stopMode = watchSyncEffect(() => modeChanges.push([
    theme.value,
    document.documentElement.dataset.theme,
    classes.has("dark"),
  ]));
  const stopColor = watchSyncEffect(() => colorChanges.push([
    colorTheme.value,
    document.documentElement.dataset.colorTheme,
  ]));
  t.after(stopMode);
  t.after(stopSelectedMode);
  t.after(stopColor);

  saveThemePreference("dark");
  assert.equal(storage.get("task-handoff.theme"), "dark");
  assert.equal(colorTheme.value, "ink");
  saveThemePreference("system");
  assert.equal(storage.get("task-handoff.theme"), "system");
  assert.equal(theme.value, "dark");
  saveColorTheme("graphite");
  assert.equal(storage.get("task-handoff.color-theme"), "graphite");
  assert.equal(colorTheme.value, "graphite");
  assert.equal(theme.value, "dark");
  systemDark = false;
  onSystemThemeChange({ matches: false });
  assert.equal(selectedTheme.value, "system");
  assert.equal(theme.value, "light");
  onStorage({ key: "task-handoff.theme", newValue: "light" });
  onStorage({ key: "task-handoff.theme", newValue: "invalid" });
  onStorage({ key: "task-handoff.theme", newValue: null });
  assert.equal(theme.value, "light");
  onStorage({ key: "task-handoff.color-theme", newValue: "ink" });
  onStorage({ key: "task-handoff.color-theme", newValue: "invalid" });
  onStorage({ key: "task-handoff.color-theme", newValue: null });
  assert.equal(colorTheme.value, "graphite");
  assert.deepEqual(selectedModeChanges, ["light", "dark", "system", "light", "system"]);
  assert.deepEqual(modeChanges, [
    ["light", "light", false],
    ["dark", "dark", true],
    ["light", "light", false],
  ]);
  assert.deepEqual(colorChanges, [
    ["ink", "ink"],
    ["graphite", "graphite"],
    ["ink", "ink"],
    ["graphite", "graphite"],
  ]);
  assert.equal(useThemePreference().value, "light");
  assert.equal(useColorTheme().value, "graphite");
});
