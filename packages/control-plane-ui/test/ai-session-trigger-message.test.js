import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";

import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";
import { aiSessionUserMessageSegments, joinAiSessionUserMessageText } from "../src/components/ai-session/aiSessionUserMessages.ts";

const triggerMessage = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTriggerMessage.vue", import.meta.url), "utf8");
const content = fs.readFileSync(new URL("../src/components/ai-session/AiSessionUserMessageContent.vue", import.meta.url), "utf8");
const block = fs.readFileSync(new URL("../src/components/ai-session/AiSessionUserMessageBlock.vue", import.meta.url), "utf8");
const timeline = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTimelineView.vue", import.meta.url), "utf8");

test("trigger-only user messages remain in the prompt group without leaking marker text", () => {
  const segments = aiSessionUserMessageSegments([
    { id: "trigger-only", text: "   ", attachments: [], trigger: { name: "Watcher", sourceType: "script" } },
    { id: "follow-up", text: "Follow up", attachments: [] },
  ]);

  assert.deepEqual(segments.map((message) => message.id), ["trigger-only", "follow-up"]);
  assert.equal(joinAiSessionUserMessageText(segments), "Follow up");
});

test("trigger messages render a standalone card with a prompt preview and full prompt tooltip", () => {
  assert.match(triggerMessage, /import \{ Zap \} from "@lucide\/vue";/);
  assert.match(triggerMessage, /<Zap :size="14" \/>/);
  assert.match(triggerMessage, /<HoverCard :open-delay="120" :close-delay="120">/);
  assert.match(triggerMessage, /const promptPreview = computed\(\(\) => props\.prompt\.replace\(\/\\s\+\/g, " "\)\.trim\(\)\);/);
  assert.match(triggerMessage, /<span v-if="hasPrompt" class="ai-session-trigger-message__prompt">\{\{ promptPreview \}\}<\/span>/);
  assert.match(triggerMessage, /<HoverCardContent class="ai-session-trigger-tooltip"[\s\S]*sessions\.triggerMessage\.prompt[\s\S]*\{\{ prompt \}\}/);
  assert.doesNotMatch(triggerMessage, /sessions\.triggerMessage\.(sentBy|viewPrompt)/);
  assert.match(triggerMessage, /t\("sessions\.triggerMessage\.source"\)/);
  assert.match(triggerMessage, /sessions\.triggerMessage\.sourceTypes\.\$\{props\.trigger\.sourceType\}/);
  const triggerSurface = triggerMessage.match(/<HoverCardTrigger as-child>[\s\S]*?<\/HoverCardTrigger>/)?.[0] || "";
  assert.doesNotMatch(triggerSurface, /\{\{ prompt \}\}/);
  assert.match(triggerSurface, /\{\{ promptPreview \}\}/);
  assert.match(triggerMessage, /\.ai-session-trigger-message__surface\s*\{[^}]*border: 1px solid color-mix\(in srgb, var\(--brand-accent\) 28%, var\(--line\)\);[^}]*background: color-mix\(in srgb, var\(--brand-accent\) 7%, var\(--surface-raised\)\);/);
  assert.match(triggerMessage, /\.ai-session-trigger-message__surface\s*\{[^}]*min-inline-size: min\(100%, 230px\);[^}]*max-inline-size: min\(100%, 360px\);/);
  assert.match(triggerMessage, /\.ai-session-trigger-message__prompt\s*\{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  assert.match(triggerMessage, /max-width: min\(360px, var\(--reka-hover-card-content-available-width, calc\(100vw - 24px\)\)\);/);
  assert.match(triggerMessage, /max-height: var\(--reka-hover-card-content-available-height, calc\(100vh - 24px\)\);/);
  assert.match(triggerMessage, /overflow-y: auto;/);
  assert.match(triggerMessage, /:global\(\.ai-session-trigger-tooltip__prompt-body\)\s*\{[^}]*white-space: pre-wrap;/);
  assert.doesNotMatch(triggerMessage, /<Popover\b/);
});

test("trigger prompt is omitted from the message body and only passed to the trigger card", () => {
  assert.match(content, /<AiSessionTriggerMessage v-if="trigger" :trigger="trigger" :prompt="content" \/>/);
  assert.match(content, /<MarkdownContent v-else-if="content"/);
  assert.match(timeline, /\.ai-session-timeline-message:has\(> \.ai-session-timeline-prompt-message:only-child \.ai-session-trigger-message\)\s*\{[^}]*background: transparent;[^}]*padding: 0;/);
  assert.match(block, /v-if="message\.text\.trim\(\) \|\| message\.trigger"[\s\S]*?:trigger="message\.trigger"/);
  assert.match(block, /await navigator\.clipboard\.writeText\(props\.message\.text\);/);
  assert.doesNotMatch(block, /writeText\([^\n]*trigger/);
  assert.match(timeline, /firstMessage\?\.text\.trim\(\) \|\| promptTurns\[virtualTurn\.index\]\.firstMessage\?\.trigger[\s\S]*?:trigger="promptTurns\[virtualTurn\.index\]\.firstMessage\?\.trigger"/);
  assert.match(timeline, /message\.text\.trim\(\) \|\| message\.trigger[\s\S]*?:trigger="message\.trigger"/);
  assert.match(timeline, /lastAdjustment\?\.text\.trim\(\) \|\| promptTurns\[virtualTurn\.index\]\.lastAdjustment\?\.trigger[\s\S]*?:trigger="promptTurns\[virtualTurn\.index\]\.lastAdjustment\?\.trigger"/);
});

test("trigger card and message content render a prompt preview in place of the markdown body", async (context) => {
  const server = await createServer({
    appType: "custom",
    logLevel: "silent",
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { middlewareMode: true },
  });
  context.after(() => server.close());
  const { default: AiSessionTriggerMessage } = await server.ssrLoadModule("/src/components/ai-session/AiSessionTriggerMessage.vue");
  const { default: AiSessionUserMessageContent } = await server.ssrLoadModule("/src/components/ai-session/AiSessionUserMessageContent.vue");
  const trigger = { name: "Nightly review", sourceType: "schedule", eventSummary: "Review changed files" };
  const prompt = "Review the latest changes\nand summarize the risks.";

  const cardApp = createSSRApp({
    render: () => h(AiSessionTriggerMessage, { trigger, prompt }),
  });
  cardApp.use(createControlPlaneI18nForTest("en-US"));
  const cardHtml = await renderToString(cardApp);

  assert.match(cardHtml, /class="ai-session-trigger-message__surface"/);
  assert.match(cardHtml, /Nightly review/);
  assert.match(cardHtml, /aria-label="Nightly review, Triggered by: Schedule, Review changed files"/);
  assert.match(cardHtml, /class="ai-session-trigger-message__prompt"[^>]*>Review the latest changes and summarize the risks\.<\/span>/);
  assert.doesNotMatch(cardHtml, /markdown-content/);

  const messageApp = createSSRApp({
    render: () => h(AiSessionUserMessageContent, { content: prompt, trigger }),
  });
  messageApp.use(createControlPlaneI18nForTest("en-US"));
  const messageHtml = await renderToString(messageApp);

  assert.match(messageHtml, /class="ai-session-trigger-message"/);
  assert.match(messageHtml, /Nightly review/);
  assert.match(messageHtml, /class="ai-session-trigger-message__prompt"[^>]*>Review the latest changes and summarize the risks\.<\/span>/);
  assert.doesNotMatch(messageHtml, /markdown-content/);
});
