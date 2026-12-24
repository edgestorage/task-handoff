import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const label = fs.readFileSync(new URL("../src/components/ai-session/AiSessionMentionLabel.vue", import.meta.url), "utf8");

test("composer and message mentions share a bounded, single-line label", () => {
  for (const surface of ["AiSessionComposerMention", "AiSessionUserMessageContent"]) {
    const source = fs.readFileSync(new URL(`../src/components/ai-session/${surface}.vue`, import.meta.url), "utf8");
    assert.match(source, /<AiSessionMentionLabel\b/);
  }
  assert.match(label, /\.ai-session-mention\s*\{[^}]*max-inline-size: min\(100%, 240px\);/);
  assert.match(label, /\.ai-session-mention-label > span\s*\{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  assert.match(label, /:aria-label="reference\.name"/);
});

test("resource mentions use an interactive hover card instead of a click popover", () => {
  assert.match(label, /<HoverCard :open-delay="120" :close-delay="120">/);
  assert.match(label, /<HoverCardContent class="ai-session-mention-tooltip"[\s\S]*reference\.name[\s\S]*reference\.path/);
  assert.doesNotMatch(label, /<Popover\b/);
  assert.doesNotMatch(label, /PopoverTrigger|PopoverContent/);
});

test("hover cards expose a localized go-to action for navigable resources", () => {
  assert.match(label, /const canGoToResource = computed\(\(\) => Boolean\(resourceAction\.value\?\.available && resourceAction\.value\.open\)\);/);
  assert.match(label, /t\("sessions\.composer\.goTo"\)/);
  assert.match(label, /<span v-if="actionable" class="ai-session-mention-tooltip__actions">[\s\S]*@click\.stop="activate"/);
  assert.match(label, /props\.reference\.kind === "browser-tab"[\s\S]*referenceAction\?\.\(props\.reference\)/);
});

test("resource mention labels preserve canonical navigation on activation", () => {
  assert.match(label, /const actionable = computed\(\(\) => openable\.value \|\| canGoToResource\.value\);/);
  assert.match(label, /function activate\(\) \{[\s\S]*else if \(canGoToResource\.value\) resourceAction\.value\?\.open\?\.\(\);/);
});

test("instance mentions show details and availability without a go-to action", () => {
  const actions = label.slice(label.indexOf("const resourceAction ="), label.indexOf("const unavailableLabel ="));
  assert.doesNotMatch(actions, /"instance"/);
  assert.match(label, /v-if="targetInstance"[^>]*>\{\{ instanceMentionDescription\(/);
  assert.match(label, /const resourceUnavailable = computed\(\(\) => props\.reference\.kind === "instance"\s*\? !targetInstance\.value/);
});

test("mention tooltips stay inside the floating content bounds", () => {
  assert.match(label, /max-width: min\(360px, var\(--reka-hover-card-content-available-width, calc\(100vw - 24px\)\)\);/);
  assert.match(label, /max-height: var\(--reka-hover-card-content-available-height, calc\(100vh - 24px\)\);/);
  assert.match(label, /grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(label, /overflow-y: auto;/);
});
