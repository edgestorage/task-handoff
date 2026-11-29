import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const theme = readFileSync(new URL("./theme.css", import.meta.url), "utf8");

function themeBlock(selector) {
  const start = theme.search(selector);
  assert.notEqual(start, -1, `missing theme block ${selector}`);
  const end = theme.indexOf("\n  }", start);
  assert.notEqual(end, -1, `unterminated theme block ${selector}`);
  const declarations = new Map();
  for (const match of theme.slice(start, end).matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    declarations.set(match[1], match[2].trim());
  }
  return declarations;
}

function toRgb(value, label) {
  const hsl = value.match(/^hsl\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*\)$/);
  if (hsl) {
    const [hue, saturation, lightness] = [Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100];
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const sector = (hue / 60) % 6;
    const second = chroma * (1 - Math.abs((sector % 2) - 1));
    const [r, g, b] = sector < 1 ? [chroma, second, 0]
      : sector < 2 ? [second, chroma, 0]
      : sector < 3 ? [0, chroma, second]
      : sector < 4 ? [0, second, chroma]
      : sector < 5 ? [second, 0, chroma]
      : [chroma, 0, second];
    const offset = lightness - chroma / 2;
    return [r, g, b].map((channel) => channel + offset);
  }
  const hex = value.match(/^#([\da-f]{6})$/i);
  if (hex) return [0, 2, 4].map((index) => Number.parseInt(hex[1].slice(index, index + 2), 16) / 255);
  assert.fail(`unsupported color ${label}: ${value}`);
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((channel) => channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function shadowAlpha(value, label) {
  const match = value.match(/^rgb\(\s*[\d.]+\s+[\d.]+\s+[\d.]+\s*\/\s*([\d.]+)%\s*\)$/);
  assert.ok(match, `${label} must be an rgb() shadow color with a percentage alpha, got ${value}`);
  return Number(match[1]);
}

function contrast(foreground, background) {
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

// Accent-colored foregrounds (app icons, kickers, launch buttons, job lines) sit on these surfaces,
// so the token must stay readable instead of only matching the dark-theme tint.
const surfaceTokens = ["surface", "surface-raised", "surface-inset", "surface-overlay"];

const themeBlocks = [
  ["light", /:root,\s*:root\[data-theme="light"\]\s*\{/],
  ["dark", /:root\.dark,\s*:root\[data-theme="dark"\]\s*\{/],
];

// Light surfaces show shadow contrast much more strongly, so the shared shadow color carries a per-theme alpha.
test("light theme keeps the shared shadow color softer than the dark theme", () => {
  const light = themeBlock(themeBlocks[0][1]).get("shadow-color");
  const dark = themeBlock(themeBlocks[1][1]).get("shadow-color");
  assert.ok(light, "light theme must declare --shadow-color");
  assert.ok(dark, "dark theme must declare --shadow-color");
  const lightAlpha = shadowAlpha(light, "light --shadow-color");
  const darkAlpha = shadowAlpha(dark, "dark --shadow-color");
  assert.ok(
    lightAlpha < darkAlpha,
    `light --shadow-color (${light}) must stay softer than dark (${dark})`,
  );
});

for (const [themeName, selector] of themeBlocks) {
  test(`${themeName} theme keeps the muted brand accent readable on every surface`, () => {
    const declarations = themeBlock(selector);
    const accent = declarations.get("brand-accent-muted");
    assert.ok(accent, `${themeName} theme must declare --brand-accent-muted`);
    for (const token of surfaceTokens) {
      const surface = declarations.get(token);
      assert.ok(surface, `${themeName} theme must declare --${token}`);
      const ratio = contrast(toRgb(accent, "--brand-accent-muted"), toRgb(surface, `--${token}`));
      assert.ok(
        ratio >= 4.5,
        `${themeName} theme --brand-accent-muted (${accent}) on --${token} (${surface}) is ${ratio.toFixed(2)}:1, expected at least 4.5:1`,
      );
    }
  });
}

test("Markdown links use a readable semantic color in both themes", () => {
  const lightRoot = themeBlock(/:root\s*\{/);
  const light = themeBlock(themeBlocks[0][1]);
  const dark = themeBlock(themeBlocks[1][1]);
  const linkColors = [
    ["light", lightRoot.get("markdown-link-color"), light],
    ["dark", dark.get("markdown-link-color"), dark],
  ];

  for (const [themeName, linkColor, declarations] of linkColors) {
    assert.ok(linkColor, `${themeName} theme must declare --markdown-link-color`);
    for (const token of surfaceTokens) {
      const surface = declarations.get(token);
      assert.ok(surface, `${themeName} theme must declare --${token}`);
      const ratio = contrast(toRgb(linkColor, "--markdown-link-color"), toRgb(surface, `--${token}`));
      assert.ok(
        ratio >= 4.5,
        `${themeName} theme --markdown-link-color (${linkColor}) on --${token} (${surface}) is ${ratio.toFixed(2)}:1, expected at least 4.5:1`,
      );
    }
  }
});

test("body uses a stable CJK fallback after the system Latin font", () => {
  const body = theme.match(/body\s*\{([^}]+)\}/s)?.[1] ?? "";
  const family = body.match(/font-family:\s*([^;]+);/s)?.[1]?.replace(/\s+/g, " ").trim() ?? "";

  assert.match(family, /Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI",/);
  assert.match(family, /"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", sans-serif/);
  assert.ok(family.indexOf("system-ui") < family.indexOf('"PingFang SC"'));
});
