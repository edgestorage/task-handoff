import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const label = fs.readFileSync(new URL("../src/components/ai-session/AiSessionMentionLabel.vue", import.meta.url), "utf8");

test("AI Session mentions use the shared tooltip while Terminal and browser tabs keep their detail popover", () => {
  assert.match(label, /const usesPopover = computed\(\(\) => props\.reference\.kind === "terminal" \|\| props\.reference\.kind === "browser-tab"\);/);
  assert.match(label, /<Popover v-if="usesPopover">/);
  assert.match(label, /<TooltipContent class="ai-session-mention-tooltip"[\s\S]*reference\.name[\s\S]*reference\.path/);
});

test("AI Session tooltip mentions preserve canonical navigation on activation", () => {
  assert.match(label, /const actionable = computed\(\(\) => openable\.value \|\|[\s\S]*props\.reference\.kind === "ai-session"[\s\S]*resourceAction\.value\?\.available/);
  assert.match(label, /function activate\(\) \{[\s\S]*props\.reference\.kind === "ai-session" && resourceAction\.value\?\.available\) resourceAction\.value\.open\?\.\(\);/);
});
