import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const widget = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionThMiniAppWidget.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");

test("session switching hides the widget without removing its layout slot", () => {
  assert.match(widget, /switching\?: boolean/);
  assert.match(widget, /'is-session-switching': switching/);
  assert.match(widget, /\.session-th-mini-app-widget\.is-session-switching \{\s*opacity: 0;\s*pointer-events: none;\s*transition: none;/);
  assert.match(panel, /:switching="selectedSessionContentState === 'loading' \|\| detailTransitioning"/);
});

test("widget header keeps the title and subtitle on one bordered line", () => {
  assert.match(widget, /\.session-th-mini-app-widget \{[\s\S]*?border: 1px solid var\(--line-subtle\);[\s\S]*?border-radius: 10px;/);
  assert.match(widget, /\.session-th-mini-app-widget-header \{[\s\S]*?border-bottom: 1px solid var\(--line-subtle\);/);
  assert.match(widget, /\.session-th-mini-app-widget-heading \{[\s\S]*?flex-wrap: nowrap;/);
  assert.match(widget, /\.session-th-mini-app-widget-heading small \{[\s\S]*?text-overflow: ellipsis;[\s\S]*?white-space: nowrap;/);
});
