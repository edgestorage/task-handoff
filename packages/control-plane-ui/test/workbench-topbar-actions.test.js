import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";

const source = async (path) => fs.readFile(new URL(`../src/${path}`, import.meta.url), "utf8");

test("Home restores the minimized App dock before the session tools in both window layouts", async () => {
  const [preview, frame, minimizer, styles] = await Promise.all([
    source("apps/control-plane/instance-detail/SessionPreview.vue"),
    source("apps/control-plane/ai-board/FloatingDockFrame.vue"),
    source("apps/control-plane/FloatingPanelMinimizer.vue"),
    source("apps/control-plane/instance-detail/SessionPreview.css"),
  ]);
  assert.match(preview, /<div class="session-preview-tools">\s*<div id="session-preview-floating-panel-actions" class="contents" \/>\s*<RepositoryEnvironment/);
  assert.match(frame, /:target="appDock \? '#session-preview-floating-panel-actions' : '#workbench-floating-panel-actions'"/);
  assert.match(minimizer, /<Teleport :to="target">/);
  assert.match(minimizer, /!tabs \|\| tabs\.classList\.contains\("split"\)/);
  assert.match(styles, /\.session-preview-toolbar\.split:has\(#session-preview-floating-panel-actions > \*\)/);
});

test("update and floating panel share one trailing divider and a fixed flight target during width transitions", async () => {
  const [workbench, styles, minimizer] = await Promise.all([
    source("apps/control-plane/ControlPlaneWorkbench.vue"),
    source("apps/control-plane/ControlPlaneWorkbench.css"),
    source("apps/control-plane/FloatingPanelMinimizer.vue"),
  ]);
  const leading = workbench.slice(workbench.indexOf('ref="workbenchActions"'), workbench.indexOf('class="workbench-view-switcher"'));
  assert.match(leading, /update-indicator[\s\S]*id="workbench-floating-panel-actions"[\s\S]*story-resource-toggle-divider workbench-leading-divider/);
  assert.equal(leading.match(/story-resource-toggle-divider/g)?.length, 1);
  assert.match(styles, /:not\(:has\(\.update-indicator, #workbench-floating-panel-actions > \*\)\) \.workbench-leading-divider \{\s*display: none;/);
  assert.match(minimizer, /<Transition name="floating-panel-slot">\s*<span v-if="minimized" ref="slot" class="floating-panel-slot" :class="\{ 'has-label': labelVisible \}">\s*<span ref="anchor"/);
  assert.match(minimizer, /\.floating-panel-slot \{[^}]*justify-content: flex-end;[^}]*width: 30px;/);
  assert.match(minimizer, /\.floating-panel-slot\.has-label \{ width: auto; \}/);
  assert.match(minimizer, /<span v-if="labelVisible" class="floating-panel-label">\{\{ title \}\}<\/span>/);
  assert.match(minimizer, /floatingPanelLabelFits/);
  assert.match(minimizer, /titlebarTabContentWidth/);
  assert.match(styles, /floating-panel-slot-enter-active\),[^{}]*action-inbox-slot-leave-active \{[^}]*transition: width 180ms/);
});

test("floating panel restore label only expands when the titlebar tab strip keeps its content width", async () => {
  const { floatingPanelLabelFits, floatingPanelLabelExtraWidth } = await import("../src/apps/control-plane/floatingPanelLabel.ts");
  const labelWidth = 92;
  const extra = floatingPanelLabelExtraWidth(labelWidth);
  assert.equal(extra, 102);
  assert.equal(floatingPanelLabelFits({ labelWidth, tabsWidth: 966, tabContentWidth: 132, labelShown: false }), true);
  assert.equal(floatingPanelLabelFits({ labelWidth, tabsWidth: 186, tabContentWidth: 132, labelShown: false }), false);
  assert.equal(floatingPanelLabelFits({ labelWidth, tabsWidth: 864, tabContentWidth: 132, labelShown: true }), true);
  assert.equal(floatingPanelLabelFits({ labelWidth, tabsWidth: 140, tabContentWidth: 132, labelShown: true }), false);
  assert.equal(floatingPanelLabelFits({ labelWidth: 240, tabsWidth: 366, tabContentWidth: 132, labelShown: false }), false);
  assert.equal(floatingPanelLabelFits({ labelWidth: 0, tabsWidth: 966, tabContentWidth: 132, labelShown: false }), false);
});

test("topbar navigation uses fill states without nested control borders", async () => {
  const [workbench, styles, appStyles] = await Promise.all([
    source("apps/control-plane/ControlPlaneWorkbench.vue"),
    source("apps/control-plane/ControlPlaneWorkbench.css"),
    source("styles/app.css"),
  ]);

  assert.match(workbench, /variant="ghost" size="sm" class="control-plane-settings-trigger"/);
  assert.match(workbench, /variant="ghost" size="sm" class="control-plane-user-trigger" :class="\{ active: settingsMode \}"/);
  assert.match(workbench, /class="workbench-view-switcher" :class="\{ inactive: settingsMode \}"/);
  assert.match(workbench, /:class="\{ active: !settingsMode && workbenchView === option\.value \}"/);
  assert.match(workbench, /:aria-pressed="!settingsMode && workbenchView === option\.value"/);
  assert.match(workbench, /const width = count \* 76;/);
  assert.match(workbench, /"--workbench-view-item-width": `calc\(100% \/ \$\{count\}\)`/);
  assert.match(workbench, /"--workbench-view-active-offset": activeIndex === 0 \? "0px" : `calc\(100% \/ \$\{count\} \* \$\{activeIndex\}\)`/);
  assert.match(appStyles, /:root:not\(\.dark\):not\(\[data-theme="dark"\]\),[\s\S]*?--workbench-view-switcher-bg: var\(--surface-hover\);[\s\S]*?--workbench-view-selection-bg: var\(--surface-active\);[\s\S]*?--workbench-view-selection-fg: #1c1c1e;/);
  assert.match(appStyles, /:root\.dark,[\s\S]*?:root\[data-theme="dark"\] \{[\s\S]*?--workbench-view-switcher-bg: var\(--control-plane-pill-bg\);[\s\S]*?--workbench-view-selection-bg: var\(--surface-active\);[\s\S]*?--workbench-view-selection-fg: var\(--control-plane-heading\);/);
  assert.match(styles, /\.workbench-view-switcher \{[^}]*height: 30px;[^}]*width: 304px;[^}]*border: 0;[^}]*background: transparent;[^}]*box-shadow: none;[^}]*\}/);
  assert.match(styles, /\.workbench-view-switcher::before \{[^}]*background: var\(--workbench-view-selection-bg, hsl\(var\(--accent\)\)\);[^}]*box-shadow: none;/);
  assert.match(styles, /\.workbench-view-switcher\.inactive::before \{\s*opacity: 0;/);
  assert.match(styles, /\.workbench-view-option \{[^}]*font-size: 12px;[^}]*padding: 0 8px;/);
  assert.match(styles, /\.workbench-view-option\.active \{[^}]*background: transparent;[^}]*color: var\(--workbench-view-selection-fg, hsl\(var\(--accent-foreground\)\)\);/);
  assert.match(styles, /\.control-plane-settings-trigger\.inline-flex,\s*\.control-plane-user-trigger\.inline-flex \{[^}]*height: 32px;[^}]*margin-left: 8px;[^}]*border: 0;[^}]*background: transparent;[^}]*box-shadow: none;[^}]*padding-inline: 9px;/);
  assert.match(styles, /\.control-plane-settings-trigger\.inline-flex::before,\s*\.control-plane-user-trigger\.inline-flex::before \{[^}]*left: -8px;[^}]*width: 1px;[^}]*height: 16px;/);
  assert.match(styles, /\.control-plane-shell\[data-header-density="compact"\] \.control-plane-settings-trigger\.inline-flex,[\s\S]*?\.control-plane-shell\[data-header-density="compact"\] \.control-plane-user-trigger\.inline-flex \{\s*height: 30px;/);
});

test("compact topbar keeps the view switcher from crowding out instance selection", async () => {
  const styles = await source("apps/control-plane/ControlPlaneWorkbench.css");
  assert.match(styles, /@media \(max-width: 520px\) \{[\s\S]*?\.workbench-view-switcher,\s*\.workbench-view-switcher\[data-option-count\] \{\s*width: 120px;/);
});
