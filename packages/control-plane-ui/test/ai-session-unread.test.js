import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const root = new URL("../src/", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

test("AI session unread travels with the instance session stream and is cleared by the read action", () => {
  const events = read("apps/control-plane/useControlPlaneEvents.ts");
  const store = read("apps/control-plane/useAiSessionStore.ts");
  const board = read("apps/control-plane/ai-board/AiSessionBoardView.vue");
  const card = read("apps/control-plane/ai-board/AiSessionCard.vue");
  const sessions = read("apps/control-plane/instance-detail/useActiveInstanceSessions.ts");
  const panel = read("apps/control-plane/instance-detail/AiSessionPanel.vue");
  const panelStyles = read("apps/control-plane/instance-detail/AiSessionPanel.css");
  const sharedState = fs.readFileSync(new URL("../../control-plane-client/src/ai-session-state.ts", import.meta.url), "utf8");
  const sharedSessions = fs.readFileSync(new URL("../../control-plane-client/src/ai-sessions.ts", import.meta.url), "utf8");
  const capsule = read("components/ai-session/AiSessionRunningTurnCapsule.vue");

  assert.doesNotMatch(events, /AiSessionUnreadEventType|applyUnreadEvent/);
  assert.match(store, /applyControlPlaneAiSessionStreamEvent/);
  assert.doesNotMatch(store, /applyAiSessionUnreadState|deriveAiSessionUnread/);
  assert.doesNotMatch(sharedState, /deriveAiSessionUnreadAfterStreamEvent|applyAiSessionUnreadState/);
  assert.match(sharedSessions, /export const ControlPlaneAiSessionSummarySchema = AiSessionSummarySchema/);
  assert.match(sharedSessions, /markRead\(instanceId: string, sessionId: string\)/);
  assert.match(board, /selectedCardShowsLatest[\s\S]*markAiSessionRead\(card\.instance\.id, card\.session\.id\)/);
  assert.doesNotMatch(sessions, /markAiSessionRead/);
  assert.match(panel, /selectedSessionShowsLatest[\s\S]*markAiSessionRead\(props\.instance\.id, current\.id\)/);
  assert.match(card, /:data-unread="card\.session\.unread \? 'true' : undefined"[\s\S]*?<span v-if="card\.session\.unread" class="ai-session-unread-dot"/);
  assert.match(panel, /:data-unread="session\.unread \? 'true' : undefined"[\s\S]*?<span v-if="session\.unread" class="ai-session-unread-dot"/);
  assert.match(card, /\.ai-session-unread-dot \{[\s\S]*?position: absolute;[\s\S]*?top: 13px;[\s\S]*?right: 32px;[\s\S]*?background: var\(--status-info\);/);
  assert.match(panelStyles, /\.ai-session-unread-dot \{[\s\S]*?position: absolute;[\s\S]*?top: 13px;[\s\S]*?right: 32px;[\s\S]*?background: var\(--status-info\);/);
  assert.doesNotMatch(card, /ai-board-card-tools/);
  assert.doesNotMatch(panel, /session-ai-card-tools/);
  assert.match(capsule, /latestTurnRunning\.value \|\| Boolean\(props\.session\?\.unread\)/);
  assert.match(capsule, /backLatestMessage/);
  assert.match(capsule, /ai-session-running-capsule__unread \{[\s\S]*?background: var\(--status-info\);/);
});

test("an AI session can be marked unread again without being cleared by its open detail view", () => {
  const menu = read("components/ai-session/AiSessionCardContextMenu.vue");
  const queries = read("api/queries.ts");
  const board = read("apps/control-plane/ai-board/AiSessionBoardView.vue");
  const card = read("apps/control-plane/ai-board/AiSessionCard.vue");
  const panel = read("apps/control-plane/instance-detail/AiSessionPanel.vue");
  const story = read("apps/control-plane/story/StoryView.vue");
  const sharedSessions = fs.readFileSync(new URL("../../control-plane-client/src/ai-sessions.ts", import.meta.url), "utf8");
  const en = read("i18n/locales/en-US/sessions.ts");
  const zh = read("i18n/locales/zh-CN/sessions.ts");

  assert.match(sharedSessions, /markUnread\(instanceId: string, sessionId: string\)[\s\S]*\/unread/);
  assert.match(queries, /sharedAiSessionsApi\.markUnread\(instanceId, sessionId\)/);
  assert.match(menu, /v-if="canMarkUnread && !isUnread"[\s\S]*@select="\$emit\('markUnread'\)"/);
  assert.match(menu, /sessions\.actions\.markUnread/);
  const storyMenuIndex = menu.indexOf('@update:open="onStoryMenuOpen"');
  const markUnreadIndex = menu.indexOf('v-if="canMarkUnread && !isUnread"');
  const openAppIndex = menu.indexOf('v-if="canOpenApp"');
  assert.ok(storyMenuIndex < markUnreadIndex && markUnreadIndex < openAppIndex);
  assert.match(story, /:is-unread="entry\.session\.unread"[\s\S]*@mark-unread="markSessionUnread\(entry\)"/);
  assert.match(card, /:is-unread="card\.session\.unread"[\s\S]*@mark-unread="\$emit\('markUnread', card\)"/);
  assert.match(panel, /:is-unread="session\.unread"[\s\S]*@mark-unread="markSessionUnread\(session\)"/);
  assert.match(panel, /import \{[^}]*isAiSessionSideChat[^}]*\} from "@task-handoff\/protocol\/ai-sessions"/);
  assert.match(panel, /v-if="!isAiSessionSideChat\(selectedSession\) && !selectedSession\.unread"[\s\S]*?markSessionUnread\(selectedSession\)/);
  assert.match(board, /@mark-unread="markCardUnread"/);
  assert.match(board, /await markAiSessionUnread\(card\.instance\.id, card\.session\.id\)/);
  assert.match(panel, /await markAiSessionUnread\(props\.instance\.id, session\.id\)/);
  assert.match(board, /selectedCardShowsLatest = computed\([\s\S]*effectiveTimelineViewMode\.value === "full"[\s\S]*selectedCardAtLatest\.value[\s\S]*promptIndexFor\(card\) >= promptCount\(card\.session\) - 1/);
  assert.match(panel, /selectedSessionShowsLatest = computed\([\s\S]*effectiveTimelineViewMode\.value === "full"[\s\S]*isFollowingLatest\.value[\s\S]*promptIndexFor\(session\) >= latestPromptIndex\(session\)/);
  assert.doesNotMatch(board, /opened \|\| newActivity/);
  assert.doesNotMatch(panel, /opened \|\| newActivity/);
  for (const locale of [en, zh]) {
    assert.match(locale, /markUnread:/);
    assert.match(locale, /markedUnread:/);
    assert.match(locale, /markUnreadFailed:/);
  }
});
