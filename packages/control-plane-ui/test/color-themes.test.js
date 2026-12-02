import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { COLOR_THEME_IDS } from "../src/utils/theme.ts";

const themeStyles = fs.readFileSync(new URL("../src/styles/color-themes.css", import.meta.url), "utf8");
const appStyles = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
const main = fs.readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const appearanceSettings = fs.readFileSync(
  new URL("../src/apps/control-plane/settings/AppearanceSettingsSection.vue", import.meta.url),
  "utf8",
);
const aiSessionPanel = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url),
  "utf8",
);
const controlPlaneInput = fs.readFileSync(
  new URL("../src/apps/control-plane/shared/ControlPlaneInput.vue", import.meta.url),
  "utf8",
);
const controlPlaneSelect = fs.readFileSync(
  new URL("../src/apps/control-plane/shared/ControlPlaneSelect.vue", import.meta.url),
  "utf8",
);
const aiSessionContextMenu = fs.readFileSync(
  new URL("../src/components/ai-session/AiSessionCardContextMenu.vue", import.meta.url),
  "utf8",
);
const floatingSurfaceSources = [
  "components/ui/context-menu/ContextMenuContent.vue",
  "components/ui/context-menu/ContextMenuSubContent.vue",
  "components/ui/dropdown-menu/DropdownMenuContent.vue",
  "components/ui/dropdown-menu/DropdownMenuSubContent.vue",
  "components/ui/popover/PopoverContent.vue",
  "components/ui/select/SelectContent.vue",
  "components/ui/command/Command.vue",
].map((path) => [path, fs.readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")]);
const index = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");

function declarations(source, selector) {
  const start = source.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `missing ${selector}`);
  const end = source.indexOf("\n}", start);
  assert.notEqual(end, -1, `unterminated ${selector}`);
  return new Map(
    [...source.slice(start, end).matchAll(/--([\w-]+):\s*([^;]+);/g)]
      .map((match) => [match[1], match[2].trim()]),
  );
}

function toRgb(value, label) {
  const hex = value.match(/^#([\da-f]{6})$/i);
  assert.ok(hex, `unsupported color ${label}: ${value}`);
  return [0, 2, 4].map((index) => Number.parseInt(hex[1].slice(index, index + 2), 16) / 255);
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((channel) => channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground, background) {
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

const accentSelectors = {
  light: {
    graphite: ["themeStyles", ":root"],
    ink: ["themeStyles", ':root[data-theme="light"][data-color-theme="ink"]'],
  },
  dark: {
    graphite: ["themeStyles", ':root[data-theme="dark"]'],
    ink: ["themeStyles", ':root[data-theme="dark"][data-color-theme="ink"]'],
  },
};
const surfaceSelectors = {
  light: {
    graphite: ["appStyles", ':root[data-theme="light"]'],
    ink: ["themeStyles", ':root[data-theme="light"][data-color-theme="ink"]'],
  },
  dark: {
    graphite: ["appStyles", ':root[data-theme="dark"]'],
    ink: ["themeStyles", ':root[data-theme="dark"][data-color-theme="ink"]'],
  },
};
const sources = { themeStyles, appStyles };

function resolved(selectors, id, mode) {
  const [source, selector] = selectors[mode][id];
  return declarations(sources[source], selector);
}

const lightSurfaces = {
  graphite: ["#fcfcfd", "#ffffff", "#fafafb", "#f4f4f6", "#ededf0", "#e9e9ed"],
  ink: ["#ffffff", "#fafafb", "#f4f4f6", "#ededf0", "#e9e9ed"],
};
const darkSurfaces = {
  graphite: ["#1e1f24", "#1d1f23", "#191a1e", "#282a30"],
  ink: ["#17181c", "#101012", "#23252a"],
};

test("both color schemes expose the complete accent contract in both modes", () => {
  const required = [
    "theme-accent",
    "theme-accent-fill",
    "theme-accent-fill-foreground",
    "theme-accent-soft",
    "theme-accent-muted",
    "theme-focus-ring",
    "theme-primary",
    "theme-primary-foreground",
  ];

  for (const id of COLOR_THEME_IDS) {
    for (const mode of ["light", "dark"]) {
      const rules = resolved(accentSelectors, id, mode);
      for (const token of required) assert.ok(rules.get(token), `${id} ${mode} is missing --${token}`);
    }
  }
});

test("both color schemes own the complete base surface and terminal palette", () => {
  const required = [
    "background",
    "foreground",
    "card",
    "card-foreground",
    "popover",
    "popover-foreground",
    "secondary",
    "secondary-foreground",
    "muted",
    "muted-foreground",
    "accent",
    "accent-foreground",
    "border",
    "input",
    "surface",
    "surface-raised",
    "surface-subtle",
    "surface-inset",
    "surface-overlay",
    "surface-hover",
    "surface-active",
    "text",
    "text-strong",
    "text-muted",
    "text-subtle",
    "line",
    "line-subtle",
    "line-strong",
    "workspace-bg",
    "terminal-bg",
    "terminal-surface",
    "terminal-text",
    "terminal-selection",
  ];

  for (const id of COLOR_THEME_IDS) {
    for (const mode of ["light", "dark"]) {
      const rules = resolved(surfaceSelectors, id, mode);
      for (const token of required) assert.ok(rules.get(token), `${id} ${mode} is missing --${token}`);
    }
  }

  assert.equal(resolved(surfaceSelectors, "graphite", "light").get("workspace-bg"), "#fcfcfd");
  assert.equal(resolved(surfaceSelectors, "graphite", "light").get("surface-inset"), "#ffffff");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("workspace-bg"), "#ffffff");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("surface-inset"), "#ffffff");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("surface"), "#fafafb");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("surface-raised"), "#fafafb");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("surface-subtle"), "#f4f4f6");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("titlebar-overflow-fade"), "#f4f4f6");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("surface-hover"), "#ededf0");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("surface-active"), "#e9e9ed");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("line"), "#e9e9ed");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("line-subtle"), "#ececef");
  assert.equal(resolved(surfaceSelectors, "ink", "light").get("line-strong"), "#d8d8dd");
  assert.equal(resolved(surfaceSelectors, "graphite", "dark").get("workspace-bg"), "#151619");
  assert.equal(resolved(surfaceSelectors, "ink", "dark").get("workspace-bg"), "#101012");
  assert.equal(resolved(surfaceSelectors, "graphite", "dark").get("surface"), "#1e1f24");
  assert.equal(resolved(surfaceSelectors, "ink", "dark").get("surface"), "#17181c");
});

test("control plane fields, menus, and selects share the inset surface", () => {
  assert.match(controlPlaneInput, /\.control-plane-input \{[\s\S]*background: var\(--surface-inset\);/);
  assert.match(controlPlaneSelect, /\.control-plane-select \{[\s\S]*background: var\(--control-plane-select-bg\);/);
  assert.match(controlPlaneSelect, /\.control-plane-select-content\) \{[\s\S]*background: var\(--control-plane-select-content-bg\);/);
  assert.match(aiSessionContextMenu, /:global\(\.ai-session-context-menu\) \{[\s\S]*background: var\(--surface-inset\);/);
  assert.equal((appStyles.match(/--control-plane-select-bg: var\(--surface-inset\);/g) || []).length, 2);
  assert.equal((appStyles.match(/--control-plane-select-content-bg: var\(--surface-inset\);/g) || []).length, 2);
});

test("shared floating surfaces cannot override the inset surface with bg-popover", () => {
  for (const [path, source] of floatingSurfaceSources) {
    assert.match(source, /bg-\[var\(--surface-inset\)\]/, `${path} must use the inset surface`);
    assert.doesNotMatch(source, /\bbg-popover\b/, `${path} must not override the inset surface`);
  }
});

test("ink light overrides the higher-specificity base light palette", () => {
  assert.match(
    themeStyles,
    /:root:not\(\.dark\):not\(\[data-theme="dark"\]\)\[data-color-theme="ink"\],\n:root\[data-theme="light"\]\[data-color-theme="ink"\] \{/,
  );
});

test("graphite light uses a slightly darker composer surface", () => {
  const graphiteLight = declarations(themeStyles, ':root[data-theme="light"][data-color-theme="graphite"]');

  assert.equal(
    graphiteLight.get("ai-session-composer-bg"),
    "color-mix(in srgb, var(--surface-subtle) 56%, transparent)",
  );
});

test("theme accent text and filled controls remain readable", () => {
  for (const id of COLOR_THEME_IDS) {
    const lightAccent = resolved(accentSelectors, id, "light");
    const darkAccent = resolved(accentSelectors, id, "dark");
    for (const surface of lightSurfaces[id]) {
      const ratio = contrast(toRgb(lightAccent.get("theme-accent"), `${id} light accent`), toRgb(surface, surface));
      assert.ok(ratio >= 4.5, `${id} light accent on ${surface} is ${ratio.toFixed(2)}:1`);
    }
    for (const surface of darkSurfaces[id]) {
      const ratio = contrast(toRgb(darkAccent.get("theme-accent-muted"), `${id} dark accent`), toRgb(surface, surface));
      assert.ok(ratio >= 4.5, `${id} dark accent on ${surface} is ${ratio.toFixed(2)}:1`);
    }
    const fillRatio = contrast(
      toRgb(lightAccent.get("theme-accent-fill-foreground"), `${id} fill foreground`),
      toRgb(lightAccent.get("theme-accent-fill"), `${id} fill`),
    );
    assert.ok(fillRatio >= 4.5, `${id} accent fill foreground is ${fillRatio.toFixed(2)}:1`);
    const darkFillRatio = contrast(
      toRgb(darkAccent.get("theme-accent-fill-foreground"), `${id} dark fill foreground`),
      toRgb(darkAccent.get("theme-accent-fill"), `${id} dark fill`),
    );
    assert.ok(darkFillRatio >= 4.5, `${id} dark accent fill foreground is ${darkFillRatio.toFixed(2)}:1`);
  }
});

test("control plane accent aliases and hardcoded blue/cyan emphasis are centralized", () => {
  assert.match(main, /import "\.\/styles\/app\.css";\nimport "\.\/styles\/color-themes\.css";/);
  assert.doesNotMatch(appStyles, /@import "\.\/color-themes\.css";/);
  assert.match(appStyles, /--brand-accent: var\(--theme-accent\);/);
  assert.match(appStyles, /--brand-accent-fill: var\(--theme-accent-fill\);/);
  assert.match(appStyles, /--focus-ring: var\(--theme-focus-ring\);/);
  assert.match(appStyles, /--primary: var\(--theme-primary\);/);
  assert.doesNotMatch(appStyles, /rgb\(10 132 255|#0a84ff|rgb\(45 212 191|#31c6b6|#34c9bd|#2e7f8c|#126a78/i);
  assert.match(aiSessionPanel, /--ai-composer-primary-bg: var\(--brand-accent-fill\);/);
  assert.match(aiSessionPanel, /--ai-composer-primary-text: var\(--brand-accent-fill-foreground\);/);
});

test("the first paint and settings UI list every supported color scheme", () => {
  for (const id of COLOR_THEME_IDS) {
    assert.match(index, new RegExp(`"${id}"`));
    assert.match(appearanceSettings, new RegExp(`data-color-theme="${id}"`));
  }
  assert.match(appearanceSettings, /COLOR_THEME_IDS\.map/);
  assert.match(appearanceSettings, /@update:color-theme|update:colorTheme/);
});
