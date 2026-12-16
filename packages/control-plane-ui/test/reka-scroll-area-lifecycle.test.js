import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const rekaPackagePath = require.resolve("reka-ui/package.json");
const rekaPackage = JSON.parse(fs.readFileSync(rekaPackagePath, "utf8"));
const scrollAreaThumb = fs.readFileSync(
  path.join(path.dirname(rekaPackagePath), "dist/ScrollArea/ScrollAreaThumb.js"),
  "utf8",
);

test("Reka ScrollAreaThumb cancels its polling animation frame when unmounted", () => {
  assert.equal(rekaPackage.version, "2.10.1");
  assert.match(
    scrollAreaThumb,
    /onUnmounted\(\(\) => \{[\s\S]*?removeUnlinkedScrollListenerRef\.value\?\.\(\);[\s\S]*?\}\);/,
  );
});

test("scrollbars widen only the painted thumb and preserve the track on both axes", () => {
  const theme = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const scrollbar = fs.readFileSync(new URL("../src/components/ui/scroll-area/ScrollBar.vue", import.meta.url), "utf8");
  assert.match(theme, /--scrollbar-track-size: 10px;/);
  assert.match(theme, /--scrollbar-thumb-size: 4px;/);
  assert.match(theme, /--scrollbar-thumb-hover-size: 5px;/);
  assert.match(theme, /::-webkit-scrollbar-thumb:active\s*\{[^}]*--thumb-size: var\(--scrollbar-thumb-hover-size\)/);
  assert.ok(scrollbar.includes("w-[var(--scrollbar-track-size)]"));
  assert.ok(scrollbar.includes("h-[var(--scrollbar-track-size)]"));
  assert.match(scrollbar, /\.scrollbar-thumb::after\s*\{[^}]*pointer-events: none;/);
  assert.match(scrollbar, /\[data-orientation="vertical"\] \.scrollbar-thumb::after\s*\{\s*width: var\(--thumb-size/);
  assert.match(scrollbar, /\[data-orientation="horizontal"\] \.scrollbar-thumb::after\s*\{\s*height: var\(--thumb-size/);
  assert.match(scrollbar, /:is\(:hover, :active\) \.scrollbar-thumb::after\s*\{[^}]*--thumb-size: var\(--scrollbar-thumb-hover-size\)/);
  assert.match(scrollbar, /\.scrollbar-track\[data-state="hidden"\]\s*\{[^}]*pointer-events: none;/);
  assert.match(scrollbar, /\.scrollbar-track\[data-state="visible"\]\s*\{[^}]*animation: scrollbar-fade-in 140ms ease both;/);
  assert.match(scrollbar, /\.scrollbar-track\[data-state="hidden"\]\s*\{[^}]*animation: scrollbar-fade-out 140ms ease both;/);
  assert.match(scrollbar, /@keyframes scrollbar-fade-in\s*\{\s*from \{ opacity: 0; \}\s*to \{ opacity: 1; \}/);
  assert.match(scrollbar, /@keyframes scrollbar-fade-out\s*\{\s*from \{ opacity: 1; \}\s*to \{ opacity: 0; \}/);
  assert.match(scrollbar, /@media \(prefers-reduced-motion: no-preference\)/);
});
