import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const toasts = fs.readFileSync(new URL("../src/apps/control-plane/useControlPlaneToasts.ts", import.meta.url), "utf8");
const toastSurface = fs.readFileSync(new URL("../src/components/ui/sonner/Sonner.vue", import.meta.url), "utf8");
const sessionPanel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const sessionBoard = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
const sessionFork = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionFork.ts", import.meta.url), "utf8");
const storyView = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

test("control-plane toast semantics include informational outcomes", () => {
  assert.match(toasts, /ControlPlaneToastKind = "error" \| "info" \| "success"/);
  assert.match(toasts, /toast\[kind\]\(message/);
  assert.doesNotMatch(toasts, /kind: ControlPlaneToastKind\s*=/);
});

test("control-plane toasts support persistent user actions", () => {
  assert.match(toasts, /ControlPlaneToastOptions/);
  assert.match(toasts, /duration: options\.duration \?\? 6000/);
  assert.match(toasts, /options\.action \? \{ action: options\.action \}/);
  assert.match(toastSurface, /\.task-handoff-toast\[data-sonner-toast\][\s\S]*?width: 100%;/);
  assert.match(toastSurface, /\.task-handoff-toast-action,[\s\S]*?grid-column: 2;/);
});

test("control-plane toasts remain interactive above modal dialogs", () => {
  assert.match(toastSurface, /class="task-handoff-toast-layer" @pointerdown\.stop @focusin\.stop/);
  assert.match(toastSurface, /\.task-handoff-toast-layer\s*\{[\s\S]*?pointer-events:\s*none;/);
  assert.match(toastSurface, /\.task-handoff-toast\[data-sonner-toast\]\[data-visible="true"\]\s*\{[\s\S]*?pointer-events:\s*auto;/);
});

test("long-running session actions use a delayed loading toast", () => {
  assert.match(toasts, /CONTROL_PLANE_LOADING_TOAST_DELAY_MS = 800/);
  assert.match(toasts, /toast\.loading\(message, \{ duration: Infinity, closeButton: false \}\)/);
  assert.match(toasts, /globalThis\.clearTimeout\(timer\)/);
  assert.match(toasts, /toast\.dismiss\(toastId\)/);

  for (const source of [sessionPanel, sessionBoard, storyView]) {
    assert.match(source, /showDelayedControlPlaneLoadingToast\(t\("sessions\.actions\.closingSession"\)\)/);
    assert.match(source, /loadingToast\.dismiss\(\)/);
  }
  assert.match(sessionFork, /showDelayedControlPlaneLoadingToast\(t\("sessions\.actions\.forking"\)\)/);
  assert.match(sessionFork, /loadingToast\.dismiss\(\)/);
});

test("Story deletion failures use the global toast instead of the page error surface", () => {
  const deleteStory = storyView.match(/async function deleteStory[\s\S]*?(?=\nasync function renameDocument)/)?.[0] || "";
  assert.match(deleteStory, /showControlPlaneToast\(translateApiError\(/);
  assert.doesNotMatch(deleteStory, /error\.value\s*=/);
});

test("saved-outcome toasts use the success variant", () => {
  assert.match(storyView, /showControlPlaneToast\(t\("stories\.editor\.agentToolsSaved"\), "success"\)/);
  assert.match(storyView, /showControlPlaneToast\(t\("stories\.editor\.entryAgentsSaved"\), "success"\)/);
  assert.match(workbench, /showToast\(t\("instances\.environmentTemplateDialog\.saved", \{ name \}\), successToast\)/);
});

test("goal command output is informational", () => {
  assert.match(sessionPanel, /showControlPlaneToast\(result\.value \|\| t\("sessions\.panel\.noGoal"\), "info"\)/);
  assert.match(sessionBoard, /showControlPlaneToast\(result\.value \|\| t\("sessions\.panel\.noGoal"\), "info"\)/);
});
