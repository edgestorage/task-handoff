import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const appStyles = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
const aiSessionPanel = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url),
  "utf8",
);

test("keyboard focus rings are hidden through the shared switch", () => {
  assert.match(appStyles, /--focus-ring-width:\s*0px;/);
  assert.match(appStyles, /--focus-ring-offset:\s*-2px;/);
  assert.match(appStyles, /--focus-ring-color:\s*var\(--theme-accent-muted, var\(--focus-ring\)\);/);
  assert.match(
    appStyles,
    /:root :focus-visible\s*\{\s*outline:\s*var\(--focus-ring-width\) solid var\(--focus-ring-color\) !important;\s*outline-offset:\s*var\(--focus-ring-offset\) !important;/s,
  );
});

test("compact AI session header actions keep inset geometry when focus rings are enabled", () => {
  const focusRule = aiSessionPanel.match(
    /\.session-ai-select:focus-visible,\s*\.session-ai-detail-head-actions button:focus-visible\s*\{([^}]+)\}/,
  )?.[1] ?? "";

  assert.match(focusRule, /outline:\s*var\(--focus-ring-width\) solid var\(--focus-ring-color\);/);
  assert.match(focusRule, /outline-offset:\s*var\(--focus-ring-offset\);/);
  assert.doesNotMatch(focusRule, /outline-offset:\s*2px;/);
});
