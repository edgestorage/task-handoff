import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ref } from "vue";
import { parse } from "vue/compiler-sfc";
import {
  AI_SESSION_COMPOSER_DEFAULT_ROWS,
  AI_SESSION_COMPOSER_MAX_ROWS,
  AI_SESSION_COMPOSER_MIN_ROWS,
  AI_SESSION_COMPOSER_MIN_ROWS_STORAGE_KEY,
  AI_SESSION_FLOATING_COMPOSER_MIN_ROWS_STORAGE_KEY,
  sanitizeAiSessionComposerMinRows,
  useAiSessionComposerMinRows,
} from "../src/apps/control-plane/useAiSessionComposerMinRows.ts";

const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
const panelCss = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
const floatingDock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");

test("the composer measures its own width for narrow toolbar layouts", () => {
  assert.match(composer, /\.ai-session-composer \{\s*container: ai-session-composer \/ inline-size;/);
});

test("the permission trigger keeps only its icon once the composer is narrow", () => {
  assert.match(
    composer,
    /@container ai-session-composer \(max-width: 420px\) \{[\s\S]*?\.ai-session-composer__permission-trigger \{[^}]*flex: 0 0 auto;[^}]*\}[\s\S]*?\.ai-session-composer__permission-trigger span \{\s*display: none;\s*\}/,
  );
  assert.match(composer, /:aria-label="t\('sessions\.composer\.permissionMode', \{ mode: selectedPermission\.label \}\)"/);
});

test("composer icon buttons keep their round shape when the toolbar is squeezed", () => {
  assert.match(composer, /\.ai-session-composer__tool,\s*\.ai-session-composer__primary \{\s*display: inline-grid;\s*flex: 0 0 auto;/);
});

test("the stop action uses a theme-adaptive neutral treatment instead of danger colors", () => {
  assert.match(composer, /--ai-composer-stop-bg: color-mix\(in srgb, var\(--ai-composer-text, currentColor\) 10%, transparent\);/);
  assert.match(composer, /--ai-composer-stop-text: var\(--ai-composer-text, currentColor\);/);
  assert.doesNotMatch(panelCss, /--ai-composer-stop-(?:bg|text): var\(--status-danger/);
  assert.doesNotMatch(floatingDock, /--ai-composer-stop-(?:bg|text): var\(--status-danger/);
});

test("the composer editor retains the two-row default and compact overrides", () => {
  const input = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposerInput.vue", import.meta.url), "utf8");
  assert.match(composer, /<AiSessionComposerInput/);
  assert.match(composer, /\.ai-session-composer__input-anchor \{[\s\S]*?min-width: 0;[\s\S]*?min-height: calc\([\s\S]*?var\(--ai-composer-min-rows, 2\)[\s\S]*?var\(--ai-composer-input-line-height\)[\s\S]*?var\(--ai-composer-input-font-size\)[\s\S]*?var\(--ai-composer-input-chrome\)/);
  assert.match(input, /min-height: calc\([\s\S]*?var\(--ai-composer-min-rows, 2\)[\s\S]*?var\(--ai-composer-input-line-height, 1\.45\)[\s\S]*?var\(--ai-composer-input-font-size, 14px\)[\s\S]*?var\(--ai-composer-input-chrome, 20px\)/);
  assert.match(panelCss, /\.session-ai-compose \{[\s\S]*?--ai-composer-input-chrome: 14px;/);
  assert.match(floatingDock, /\.ai-board-floating-compose \{\s*--ai-composer-input-chrome: 14px;/);
});

test("the placeholder overlay shares the editor's context-specific padding", () => {
  const input = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposerInput.vue", import.meta.url), "utf8");
  assert.match(input, /padding: var\(--ai-session-composer-input-padding, 12px var\(--ai-composer-input-padding-right, 18px\) 8px 18px\);/);
  assert.match(panelCss, /\.session-ai-compose :deep\(\.ai-session-composer-input\) \{\s*--ai-session-composer-input-padding: 10px var\(--ai-composer-input-padding-right, 14px\) 4px 14px;/);
  assert.match(floatingDock, /\.ai-board-floating-compose :deep\(\.ai-session-composer-input\) \{\s*--ai-session-composer-input-padding: 10px var\(--ai-composer-input-padding-right, 14px\) 4px 14px;/);
});

test("the composer height handle snaps the persisted minimum to one through four rows", () => {
  assert.equal(AI_SESSION_COMPOSER_MIN_ROWS, 1);
  assert.equal(AI_SESSION_COMPOSER_DEFAULT_ROWS, 2);
  assert.equal(AI_SESSION_COMPOSER_MAX_ROWS, 4);
  assert.equal(sanitizeAiSessionComposerMinRows(-10), 1);
  assert.equal(sanitizeAiSessionComposerMinRows("1.6"), 2);
  assert.equal(sanitizeAiSessionComposerMinRows(4), 4);
  assert.equal(sanitizeAiSessionComposerMinRows(9), 4);
  assert.equal(sanitizeAiSessionComposerMinRows(null), 2);
  assert.equal(sanitizeAiSessionComposerMinRows("invalid"), 2);
  assert.match(composer, /:style="\{ '--ai-composer-min-rows': composerMinRows \}"/);
  assert.match(composer, /class="ai-session-composer__height-handle"[\s\S]*?role="separator"[\s\S]*?:aria-valuemin="minHeightStep"[\s\S]*?:aria-valuemax="AI_SESSION_COMPOSER_MAX_ROWS"[\s\S]*?:aria-valuenow="heightStep"[\s\S]*?:aria-valuetext="heightLabel"[\s\S]*?@pointerdown="startComposerHeightResize"[\s\S]*?@keydown="handleComposerHeightKeydown"/);
  assert.match(composer, /setHeightStep\(startStep \+ \(startY - moveEvent\.clientY\) \/ lineHeight\)/);
  assert.match(composer, /setHeightStep\(heightStep\.value \+ \(event.key === "ArrowUp" \? 1 : -1\)\)/);
});

test("without saved heights the floating composer starts compact and the inline composer starts with two rows", async () => {
  const { useAiSessionComposerMinRows } = await import("../src/apps/control-plane/useAiSessionComposerMinRows.ts?defaults");
  const browser = new EventTarget();
  browser.localStorage = { getItem: () => null };
  globalThis.window = browser;
  try {
    const floating = useAiSessionComposerMinRows(() => true);
    assert.equal(floating.heightStep.value, 0);
    assert.equal(floating.compact.value, true);
    assert.equal(floating.composerMinRows.value, 1);
    assert.equal(useAiSessionComposerMinRows().composerMinRows.value, 2);
  } finally {
    delete globalThis.window;
  }
});

test("floating resize steps preserve the original bar and a separate one-row toolbar layout", () => {
  const legacyKey = "task-handoff.control-plane.ai-session-composer-min-rows";
  const floatingKey = AI_SESSION_FLOATING_COMPOSER_MIN_ROWS_STORAGE_KEY;
  assert.equal(AI_SESSION_COMPOSER_MIN_ROWS_STORAGE_KEY, legacyKey);
  const storage = new Map([[legacyKey, "3"], [floatingKey, "1"]]);
  const browser = new EventTarget();
  browser.localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  globalThis.window = browser;
  try {
    const floating = ref(true);
    const current = useAiSessionComposerMinRows(() => floating.value);
    const other = useAiSessionComposerMinRows(() => true);
    const inline = useAiSessionComposerMinRows();
    assert.equal(inline.composerMinRows.value, 3);
    assert.equal(inline.minHeightStep.value, 1);
    assert.equal(current.minHeightStep.value, 0);
    assert.equal(current.compact.value, true);
    assert.equal(current.heightStep.value, 0);
    for (const step of [1, 2, 3, 4, 3, 2, 1, 0]) {
      current.setHeightStep(step);
      assert.equal(other.heightStep.value, step);
      assert.equal(other.composerMinRows.value, Math.max(1, step));
      assert.equal(other.compact.value, step === 0);
      assert.equal(storage.get(floatingKey), step === 0 ? "compact" : `rows:${step}`);
      assert.equal(storage.get(legacyKey), "3");
    }
    assert.equal(current.setHeightStep(-1), false);
    current.setHeightStep(4);
    assert.equal(current.compact.value, false);
    assert.equal(other.composerMinRows.value, 4);
    assert.equal(storage.get(floatingKey), "rows:4");
    assert.equal(storage.get(legacyKey), "3");
    floating.value = false;
    current.setHeightStep(0);
    assert.equal(inline.composerMinRows.value, 1);
    assert.equal(current.compact.value, false);
    assert.equal(storage.get(legacyKey), "1");
    assert.equal(storage.get(floatingKey), "rows:4");
    browser.dispatchEvent(Object.assign(new Event("storage"), { key: floatingKey, newValue: "rows:1" }));
    assert.equal(other.composerMinRows.value, 1);
    assert.equal(other.compact.value, false);
    browser.dispatchEvent(Object.assign(new Event("storage"), { key: floatingKey, newValue: "compact" }));
    assert.equal(other.compact.value, true);
    floating.value = true;
    assert.equal(current.compact.value, true);
    current.setHeightStep(2);
    browser.dispatchEvent(Object.assign(new Event("storage"), { key: floatingKey, newValue: null }));
    assert.equal(current.heightStep.value, 0);
    assert.equal(current.compact.value, true);
    assert.equal(current.composerMinRows.value, 1);
    assert.equal(inline.composerMinRows.value, 1);
    current.setHeightStep(3);
    browser.dispatchEvent(Object.assign(new Event("storage"), { key: null, newValue: null }));
    assert.equal(current.compact.value, true);
    assert.equal(inline.composerMinRows.value, 2);
  } finally {
    delete globalThis.window;
  }
});

test("only floating chat and dock creation use floating preferences", () => {
  function composerModes(node) {
    if (node.tag === "AiSessionComposer") {
      return [node.props.some((prop) => prop.name === "floating" || prop.arg?.content === "floating")];
    }
    return node.children?.flatMap(composerModes) ?? [];
  }
  assert.deepEqual(composerModes(parse(panel).descriptor.template.ast), [false, true, false]);
  assert.match(panel, /ref="newSessionComposerEl"[\s\S]*?:floating="Boolean\(creationDock\)"/);
  assert.deepEqual(composerModes(parse(floatingDock).descriptor.template.ast), [true]);
});

test("the compact strip groups secondary options into nested menus", () => {
  assert.match(composer, /grid-template-areas: "files files files" "leading input actions"/);
  assert.match(composer, /\.is-compact \.ai-session-composer__toolbar \{\s*display: contents;/);
  const options = composer.match(/<DropdownMenu v-if="compactLayout">[\s\S]*?<\/DropdownMenu>/)[0];
  assert.match(options, /<DropdownMenuSub v-if="!editingLabel && sessionTriggers">[\s\S]*?<TriggerItems \/>/);
  assert.match(options, /<DropdownMenuSub v-if="!editingLabel && permissionOptions.length">[\s\S]*?<PermissionItems \/>/);
  assert.match(options, /<DropdownMenuSubTrigger :disabled="modelMenuDisabled">[\s\S]*?<ModelMenu \/>/);
});

test("the compact strip temporarily expands overflowing input and collapses when it fits again", () => {
  assert.match(composer, /const compactOverflowExpanded = ref\(false\);/);
  assert.match(composer, /const compactLayout = computed\(\(\) => compact\.value && !compactOverflowExpanded\.value\);/);
  assert.match(composer, /:class="\{ 'is-compact': compactLayout \}"/);
  assert.match(
    composer,
    /if \(compact\.value && !compactOverflowExpanded\.value\) \{[\s\S]*?element\.style\.height = "1lh";[\s\S]*?composerInputOverflowsSingleRow\(element, lineHeight\)[\s\S]*?compactOverflowExpanded\.value = true;[\s\S]*?return;/,
  );
  assert.match(
    composer,
    /if \(compact\.value\) \{[\s\S]*?compactComposerInputContentWidth\(composer, element\)[\s\S]*?composerInputFitsCompactWidth\(element, Math\.max\(0, compactWidth - 1\), lineHeight\)[\s\S]*?compactOverflowExpanded\.value = false;[\s\S]*?return;/,
  );
  assert.doesNotMatch(composer, /composerInputOverflowsSingleRow\(element, lineHeight\)\) \{\s*setHeightStep\(1\)/);
  assert.match(composer, /watch\(inputKey, \(\) => \{\s*compactOverflowExpanded\.value = false;/);
  assert.match(composer, /watch\(compact, \(isCompact\) => \{\s*if \(!isCompact\) compactOverflowExpanded\.value = false;/);
  assert.match(composer, /new ResizeObserver\([\s\S]*?resizeInput\(\);/);
});

test("the height handle stays hidden until hovered and stays on the composer's top edge", () => {
  const handle = composer.indexOf('class="ai-session-composer__height-handle"');
  const hoverZoneStart = composer.indexOf('class="ai-session-composer__height-hover-zone"');
  assert.ok(handle > composer.indexOf("<form ref=\"composerEl\""));
  assert.ok(handle > hoverZoneStart);
  assert.ok(handle < composer.indexOf('class="ai-session-composer__attachments"'));
  assert.doesNotMatch(composer.slice(hoverZoneStart, handle), /@pointerdown/);
  assert.match(composer, /\.ai-session-composer__height-hover-zone \{[\s\S]*?width: min\(320px, 60%\);[\s\S]*?opacity: 0;/);
  assert.match(composer, /\.ai-session-composer__height-handle \{[\s\S]*?width: 40px;[\s\S]*?cursor: ns-resize;/);
  assert.match(composer, /\.ai-session-composer__height-handle::before \{[\s\S]*?top: 3px;[\s\S]*?width: 22px;[\s\S]*?height: 3px;/);
  assert.match(composer, /\.ai-session-composer__height-hover-zone:is\(:hover, :focus-within\),[\s\S]*?\.ai-session-composer__height-hover-zone \{\s*opacity: 1;\s*transition-delay: 50ms;/);
});
