import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { mentionDisplayName, mentionTooltipDetail } from "../src/components/ai-session/mentionPresentation.ts";

const mention = fs.readFileSync(new URL("../src/components/ai-session/AiSessionMentionLabel.vue", import.meta.url), "utf8");
const label = fs.readFileSync(new URL("../src/components/ai-session/AiSessionInlineLabel.vue", import.meta.url), "utf8");

test("composer and message mentions share a bounded, single-line label", () => {
  for (const surface of ["AiSessionComposerMention", "AiSessionUserMessageContent"]) {
    const source = fs.readFileSync(new URL(`../src/components/ai-session/${surface}.vue`, import.meta.url), "utf8");
    assert.match(source, /<AiSessionMentionLabel\b/);
  }
  assert.match(mention, /<AiSessionInlineLabel\s[\s\S]*?:icon="icons\[reference.kind\]"/);
  assert.match(label, /\.ai-session-mention\s*\{[^}]*max-inline-size: min\(100%, 240px\);/);
  assert.match(label, /\.ai-session-mention-label > span\s*\{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  assert.match(label, /:aria-label="displayName"/);
});

test("resource mentions use an interactive hover card instead of a click popover", () => {
  assert.match(label, /<HoverCard :open-delay="120" :close-delay="120">/);
  assert.match(label, /<HoverCardContent :class="\[tooltipSurface,[\s\S]*\{\{ displayName \}\}/);
  assert.doesNotMatch(label.slice(label.indexOf("<template>")), /reference\.path|targetId|pageHost|reference\.name/);
  assert.doesNotMatch(label, /<Popover\b/);
  assert.doesNotMatch(label, /PopoverTrigger|PopoverContent/);
});

test("hover cards expose a localized go-to action for navigable resources", () => {
  assert.match(mention, /const canGoToResource = computed\(\(\) => Boolean\(resourceAction\.value\?\.available && resourceAction\.value\.open\)\);/);
  assert.match(label, /t\("sessions\.composer\.goTo"\)/);
  assert.match(label, /<Button v-if="actionable"[^>]*@click\.stop="emit\('activate'\)"/);
  assert.match(mention, /props\.reference\.kind === "browser-tab"[\s\S]*referenceAction\?\.\(props\.reference\)/);
});

test("resource mention labels preserve canonical navigation on activation", () => {
  assert.match(mention, /:actionable="actionable"[\s\S]*@activate="activate"/);
  assert.match(mention, /const actionable = computed\(\(\) => openable\.value \|\| canGoToResource\.value\);/);
  assert.match(mention, /function activate\(\) \{[\s\S]*else if \(canGoToResource\.value\) resourceAction\.value\?\.open\?\.\(\);/);
});

test("instance mentions show details and availability without a go-to action", () => {
  const actions = mention.slice(mention.indexOf("const resourceAction ="), mention.indexOf("const unavailableLabel ="));
  assert.doesNotMatch(actions, /"instance"/);
  assert.match(label, /v-if="unavailableLabel"[^>]*>\{\{ unavailableLabel \}\}<\/span>\s*<span v-else-if="detail"/);
  assert.match(mention, /:unavailable-label="resourceUnavailable \? unavailableLabel : undefined"/);
  assert.match(mention, /const resourceUnavailable = computed\(\(\) => props\.reference\.kind === "instance"\s*\? !targetInstance\.value/);
});

test("mention tooltips stay inside the floating content bounds", () => {
  assert.match(label, /max-width: min\(360px, var\(--reka-hover-card-content-available-width\)\);/);
  assert.match(label, /max-height: var\(--reka-hover-card-content-available-height\);/);
  assert.match(label, /grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(label, /overflow-y: auto;/);
});

const translate = (key) => key;

test("resource mentions never use a canonical address or opaque ID as a title", () => {
  for (const [kind, path] of [
    ["ai-session", "session://host/opaque"], ["terminal", "terminal://host/opaque"],
    ["browser-tab", "browser-tab://host/opaque"], ["instance", "instance://opaque"],
    ["app", "app://opaque"], ["plugin", "plugin://opaque"],
  ]) {
    const reference = { kind, path, name: "Review" };
    assert.equal(mentionDisplayName(reference, translate), "Review");
    assert.equal(mentionDisplayName({ ...reference, name: "opaque" }, translate), "sessions.composer.unnamedMention");
    assert.equal(mentionDisplayName({ ...reference, name: path }, translate), "sessions.composer.unnamedMention");
    assert.equal(mentionTooltipDetail(reference, undefined, undefined, translate), undefined);
  }
});

test("only workspace mentions show paths and repeated names are omitted", () => {
  const detail = (kind, name, path) => mentionTooltipDetail({ kind, name, path }, undefined, undefined, translate);
  assert.equal(detail("file", "main.ts", "src/main.ts"), "src/main.ts");
  assert.equal(detail("directory", "assets", "public/assets"), "public/assets");
  assert.equal(detail("file", "main.ts", "main.ts"), undefined);
  assert.equal(detail("skill", "Review", "/instances/opaque/skills/review/SKILL.md"), undefined);
});

test("previews show localized status or browser host without runtime identifiers", () => {
  const preview = { status: "running", cwd: "/instances/opaque", targetId: "opaque", pageHost: "renderer-webview", url: "https://example.org/path?target=opaque" };
  for (const kind of ["terminal", "ai-session"]) {
    assert.equal(mentionTooltipDetail({ kind }, preview, undefined, translate), "sessions.status.running");
  }
  assert.equal(mentionTooltipDetail({ kind: "browser-tab" }, preview, undefined, translate), "example.org");
  const instance = { status: "running", connectionStatus: "online", nodeId: "opaque", runtime: { type: "docker" } };
  assert.equal(mentionTooltipDetail({ kind: "instance" }, undefined, instance, translate), "instances.connection.online · settings.nodeDetail.runtimeDocker");
  instance.node = { name: "Laptop" };
  assert.equal(mentionTooltipDetail({ kind: "instance" }, undefined, instance, translate), "instances.connection.online · Laptop · settings.nodeDetail.runtimeDocker");
});
