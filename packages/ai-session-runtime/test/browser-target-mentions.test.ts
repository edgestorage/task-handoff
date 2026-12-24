import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBrowserTargetMentionCatalog,
  buildResourceDispatchContext,
} from "../src/ai-session-resource-mentions.ts";

const INSTANCE_ID = "ins_0000000000001";

test("instance references provide only canonical target metadata once", () => {
  const reference = { kind: "instance" as const, name: "Test box", path: "instance://ins_other" };
  const context = buildResourceDispatchContext({
    instanceId: INSTANCE_ID, currentSessionId: "current", appSessions: [], aiSessions: [], references: [reference, reference],
  });
  assert.equal(context?.match(/Instance: Test box/g)?.length, 1);
  assert.ok(context?.includes("- instanceId: ins_other\n- reference: instance://ins_other\n- inspect: thctl instance show <instanceId> --json"));
});

function page(tabRef: string, patch: Record<string, unknown> = {}) {
  return {
    sourceRef: "source_1",
    generation: 1,
    tabRef,
    instanceId: INSTANCE_ID,
    pageHost: "main-page-pool",
    title: `Tab ${tabRef}`,
    url: "https://example.com/docs",
    state: "ready",
    revision: 1,
    ...patch,
  };
}

test("browser target catalog only exposes ready pages and searches TargetId, title, and URL", () => {
  const pages = [
    page("browser_tab_a", { title: "API docs" }),
    page("browser_tab_b", { title: "", url: "https://example.com/docs?target=b" }),
    page("browser_tab_closed", { state: "unavailable" }),
    page("browser_tab_bad_host", { pageHost: "unknown" }),
    page("browser_tab_other_instance", { instanceId: "ins_0000000000002" }),
  ];

  const catalog = buildBrowserTargetMentionCatalog({
    sessionId: "ses_0000000000001",
    instanceId: INSTANCE_ID,
    pages,
  });
  assert.deepEqual(catalog.candidates.map((candidate) => candidate.targetId), ["browser_tab_a", "browser_tab_b"]);
  assert.deepEqual(catalog.candidates.map((candidate) => candidate.path), [
    "browser-tab://ins_0000000000001/browser_tab_a",
    "browser-tab://ins_0000000000001/browser_tab_b",
  ]);
  assert.equal(catalog.candidates[1]?.name, "example.com");

  assert.deepEqual(
    buildBrowserTargetMentionCatalog({
      sessionId: "ses_0000000000001",
      instanceId: INSTANCE_ID,
      pages,
      query: " TAB_A ",
    }).candidates.map((candidate) => candidate.targetId),
    ["browser_tab_a"],
  );
  assert.deepEqual(
    buildBrowserTargetMentionCatalog({
      sessionId: "ses_0000000000001",
      instanceId: INSTANCE_ID,
      pages,
      query: "EXAMPLE.COM",
    }).candidates.map((candidate) => candidate.targetId),
    ["browser_tab_a", "browser_tab_b"],
  );
});

test("browser target descriptions carry metadata without granting CDP access", () => {
  const pageValue = page("browser_tab_a", { title: "API docs", url: "https://example.com/docs#intro" });
  const context = buildResourceDispatchContext({
    instanceId: INSTANCE_ID,
    currentSessionId: "ses_current",
    appSessions: [],
    aiSessions: [],
    browserPages: [pageValue],
    references: [{
      kind: "browser-tab",
      name: "API docs",
      path: "browser-tab://ins_0000000000001/browser_tab_a",
    }],
  });

  assert.match(context || "", /Browser tab: API docs/);
  assert.match(context || "", /- targetId: browser_tab_a/);
  assert.match(context || "", /- page host: main-page-pool/);
  assert.match(context || "", /- url: https:\/\/example\.com\/docs#intro/);
  assert.match(context || "", /browser_cdp_access/);
  assert.match(context || "", /does not grant browser access/);
});

test("browser target dispatch revalidates the live TargetId and instance", () => {
  const reference = {
    kind: "browser-tab" as const,
    name: "Closed tab",
    path: "browser-tab://ins_0000000000001/browser_tab_closed",
  };
  for (const [pages, expected] of [
    [[page("browser_tab_closed", { state: "unavailable" })], "not available"],
    [[page("browser_tab_closed", { instanceId: "ins_0000000000002" })], "not available"],
    [[], "not available"],
    [[page("browser_tab_closed")], "another instance"],
  ] as const) {
    const path = expected === "another instance"
      ? "browser-tab://ins_0000000000002/browser_tab_closed"
      : reference.path;
    assert.throws(
      () => buildResourceDispatchContext({
        instanceId: INSTANCE_ID,
        currentSessionId: "ses_current",
        appSessions: [],
        aiSessions: [],
        browserPages: pages,
        references: [{ ...reference, path }],
      }),
      (error: { code?: string; message?: string }) => (
        error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE"
        && Boolean(error.message?.includes(expected))
      ),
    );
  }
});
