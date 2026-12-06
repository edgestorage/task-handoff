import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { enUS } from "../src/i18n/locales/en-US/index.ts";
import { zhCN } from "../src/i18n/locales/zh-CN/index.ts";

function source(path: string) {
  return readFileSync(new URL(`../src/apps/control-plane/${path}`, import.meta.url), "utf8");
}

function localeValue(tree: unknown, keyPath: string) {
  return keyPath.split(".").reduce((value: unknown, part) => (value as Record<string, unknown> | undefined)?.[part], tree);
}

test("the session Widget is inserted after the remote desktop card and before the conversation anchor", () => {
  const panel = source("instance-detail/AiSessionPanel.vue");
  const remoteDesktop = panel.indexOf('<div\n            v-if="selectedSessionRemoteDesktopLink && remoteDesktopAvailableForInstance"');
  const widget = panel.indexOf("<SessionThMiniAppWidget");
  const anchor = panel.indexOf('<span ref="detailBottomAnchorEl"');

  assert.ok(remoteDesktop >= 0, "AiSessionPanel should contain the remote desktop card group.");
  assert.ok(widget > remoteDesktop, "The session Widget should follow the remote desktop card group.");
  assert.ok(anchor > widget, "The session Widget should precede the conversation bottom anchor.");
  assert.match(panel, /:session-id="sessionThMiniAppWidgetSessionId"/);
  assert.match(panel, /@open-tab="emit\('openThMiniApp', instance\.id, \$event\)"/);
});

test("the Widget setup reads the conversation projection only after it is initialized", () => {
  const panel = source("instance-detail/AiSessionPanel.vue");
  const projection = panel.indexOf("conversation: selectedConversationSession");
  const widgetWatch = panel.indexOf("() => [props.instance.id, sessionThMiniAppWidgetSessionId.value] as const");

  assert.ok(projection >= 0, "AiSessionPanel should initialize the selected conversation projection.");
  assert.ok(widgetWatch > projection, "The immediate Widget watcher must run after selectedConversationSession is initialized.");
});

test("the Widget card resolves copy from the top-level sessions namespace", () => {
  for (const keyPath of [
    "sessions.widget.regionLabel",
    "sessions.widget.subtitle",
    "sessions.widget.openTab",
    "sessions.widget.dismiss",
    "sessions.widget.retry",
    "sessions.widget.loading",
    "sessions.widget.surfaceUnavailable",
  ]) {
    assert.equal(typeof localeValue(enUS, keyPath), "string", `en-US:${keyPath}`);
    assert.equal(typeof localeValue(zhCN, keyPath), "string", `zh-CN:${keyPath}`);
  }
  assert.equal(localeValue(enUS, "sessions.tabs.widget"), undefined);
  assert.equal(localeValue(zhCN, "sessions.tabs.widget"), undefined);
});

test("the Widget only offers tab expansion when the App declares the tab surface", () => {
  const widget = source("instance-detail/SessionThMiniAppWidget.vue");
  const store = source("instance-detail/useThMiniAppWidgetStore.ts");

  assert.match(widget, /<Button v-if="supportsTab"[^>]*@click="emit\('openTab', appId\)"/);
  assert.match(widget, /store\.appSurfaces\[[^\]]+\]\?\.includes\("tab"\) === true/);
  assert.match(widget, /const minHeight = computed\(\(\) => Math\.min\(preferences\.value\?\.minHeight \?\? 200, hostMaxHeight\)\)/);
  assert.match(store, /appSurfaces\[key\] = app\.surfaces/);
});

test("mounted Widgets process pending invocations after the surface becomes ready", () => {
  const widget = source("instance-detail/SessionThMiniAppWidget.vue");
  const store = source("instance-detail/useThMiniAppWidgetStore.ts");

  assert.match(widget, /watch\(surfaceReady, \(ready\) => \{\s*if \(ready\) processPending\(\);\s*\}\)/);
  assert.match(widget, /invocationId: request\.invocationId/);
  assert.match(widget, /requestId: request\.invocationId/);
  assert.match(widget, /subscribeCancellation\(props\.instanceId, props\.sessionId/);
  assert.match(widget, /cancelAgentTool\(event\.invocationId\)/);
  assert.match(widget, /store\.subscribeInvocation\(props\.instanceId, props\.sessionId/);
  assert.match(store, /ThMiniAppSessionWidgetChangedEventSchema\.safeParse\(payload\)/);
  assert.match(store, /ThMiniAppAgentInvocationRequestEventSchema\.safeParse\(payload\)/);
  assert.match(store, /const pendingVersion = state\.pendingVersion/);
  assert.match(store, /const arrivedDuringLoad = state\.pending\.filter/);
  assert.match(store, /state\.loaded = true;\s*if \(state\.pending\.length\) state\.pendingVersion \+= 1;\s*state\.pending = \[\];/);
  assert.doesNotMatch(store, /setInterval|setTimeout\([^)]*recoverOpen/);
});

test("Widget open-tab events are forwarded through every session host", () => {
  const shared = source("shared/InstanceSessionPanel.vue");
  const pane = source("instance-detail/SessionPaneContent.vue");
  const preview = source("instance-detail/SessionPreview.vue");
  const detail = source("instance-detail/InstanceDetail.vue");
  const workbench = source("ControlPlaneWorkbench.vue");
  const story = source("story/StoryView.vue");

  assert.match(shared, /@open-th-mini-app="\(instanceId, appId\) => emit\('openThMiniApp', instanceId, appId\)"/);
  assert.match(pane, /@open-th-mini-app="\(instanceId, appId\) => \$emit\('openThMiniApp', instanceId, appId\)"/);
  assert.match(preview, /@open-th-mini-app="\(instanceId, appId\) => \$emit\('openThMiniApp', instanceId, appId\)"/);
  assert.match(detail, /@open-th-mini-app="\(instanceId, appId\) => \$emit\('openThMiniApp', instanceId, appId\)"/);
  assert.match(workbench, /@open-th-mini-app="openThMiniAppFromSettings"/);
  assert.match(story, /@open-th-mini-app="openStoryThMiniAppWidgetTab"/);
});

test("Widget errors stay inside the card while retry and unmount release the surface", () => {
  const widget = source("instance-detail/SessionThMiniAppWidget.vue");
  const surface = source("instance-detail/ThMiniAppSurface.vue");

  assert.match(widget, /<p v-if="storeError"/);
  assert.match(widget, /function retry\(\)[\s\S]*surfaceKey\.value \+= 1[\s\S]*surfaceReady\.value = false/);
  assert.match(widget, /onBeforeUnmount\(\(\) => \{\s*unsubscribeInvocation\?\.\(\);\s*unsubscribeCancellation\?\.\(\);\s*unsubscribeInvoked\?\.\(\);/);
  assert.match(surface, /onBeforeUnmount\(\(\) => \{[\s\S]*void controller\.dispose\(\)/);
  assert.match(surface, /:error="state\.error"/);
});
