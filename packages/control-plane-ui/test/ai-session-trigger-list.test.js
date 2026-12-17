import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { SessionTriggerViewSchema } from "@task-handoff/protocol/triggers";
import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";

test("session trigger list shows active script runtime output and hides stale output for inactive triggers", async (context) => {
  const server = await createServer({
    appType: "custom",
    logLevel: "silent",
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { middlewareMode: true },
  });
  context.after(() => server.close());
  const { default: AiSessionTriggerList } = await server.ssrLoadModule("/src/components/ai-session/AiSessionTriggerList.vue");

  const now = "2026-12-17T00:00:00.000Z";
  const base = {
    definitionHash: "trg_0123456789abcdef",
    source: { type: "script", path: "scripts/watch.sh", args: [], runWithInstance: true },
    action: { promptTemplate: "Continue" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    target: { type: "ai-session", aiSessionId: "session-a" },
    lifecycle: "temporary",
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: now,
    updatedAt: now,
  };
  const triggers = [
    SessionTriggerViewSchema.parse({
      ...base,
      sessionTriggerId: "stg_active",
      name: "File watcher",
      state: "active",
      scriptRuntime: { revision: 2, status: "running", lastOutputLine: "watching files" },
    }),
    SessionTriggerViewSchema.parse({
      ...base,
      sessionTriggerId: "stg_paused",
      name: "Retired watcher",
      state: "paused",
      scriptRuntime: { revision: 3, status: "running", lastOutputLine: "stale output" },
    }),
  ];

  const app = createSSRApp({ render: () => h(AiSessionTriggerList, { triggers }) });
  app.use(createControlPlaneI18nForTest("en-US"));
  const html = await renderToString(app);
  const rows = [...html.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/g)].map((match) => ({ attrs: match[1], body: match[2] }));
  assert.equal(rows.length, 2);

  const active = rows.find((row) => row.attrs.includes('data-state="active"'));
  assert.ok(active);
  assert.match(active.attrs, /data-script-status="running"/);
  assert.match(active.body, />File watcher</);
  assert.match(active.body, /<span[^>]*>Running<\/span>/);
  assert.match(active.body, /class="ai-session-trigger-output"[^>]*>watching files</);

  const paused = rows.find((row) => row.attrs.includes('data-state="paused"'));
  assert.ok(paused);
  assert.doesNotMatch(paused.attrs, /data-script-status=/);
  assert.match(paused.body, />Retired watcher</);
  assert.match(paused.body, /<span[^>]*>Paused<\/span>/);
  assert.doesNotMatch(paused.body, /stale output/);
});
