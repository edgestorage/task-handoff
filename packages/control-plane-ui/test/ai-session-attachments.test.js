import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("composer supports generic files and Local Runtime path references", () => {
  const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
  assert.match(composer, /kind: "image" \| "file"/);
  assert.match(composer, /maxFileAttachmentBytes\?: number/);
  assert.match(composer, /file\.size >= \(props\.maxFileAttachmentBytes \|\| AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES\)/);
  assert.match(composer, /runtimePathAccess === "desktop-local"/);
  assert.match(composer, /runtimePathWithinWorkspace\(filePath, props\.mentionContext\.cwd\)/);
  assert.match(composer, /t\("sessions\.composer\.runtimePathOutside"\)/);
  assert.match(composer, /showControlPlaneToast\(outsideWorkspaceFiles\.has\(file\)/);
  assert.doesNotMatch(composer, /ai-session-composer__error/);
  assert.match(composer, /source: \{ type: "runtime-path", path: runtimePath \}/);
  assert.match(composer, /source: \{ type: "runtime-path", path: runtimePath \},\s*\.\.\.\(kind === "image" \? \{ file \} : \{\}\)/);
  assert.match(composer, /attachment\.kind === 'file'/);
});

test("composer file attachments use the lighter subtle surface token", () => {
  const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
  assert.match(composer, /\.ai-session-composer__attachments figure \{[\s\S]*?background: var\(--surface-subtle\);/);
});

test("composer image attachments expose upload progress, contain previews, and image copy", () => {
  const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
  const upload = fs.readFileSync(new URL("../src/components/ai-session/attachmentUpload.ts", import.meta.url), "utf8");
  const transport = fs.readFileSync(new URL("../src/api/sharedClient.ts", import.meta.url), "utf8");
  assert.match(composer, /role="progressbar"/);
  assert.match(composer, /object-fit: contain/);
  assert.match(composer, /openImagePreview\(attachment\)/);
  assert.match(composer, /<AiSessionImagePreview/);
  assert.match(composer, /<ContextMenuItem @select="copyAttachmentImage\(attachment\)">/);
  assert.match(composer, /navigator\.clipboard\.write\(\[new ClipboardItem/);
  assert.match(composer, /showControlPlaneToast\(t\("sessions\.composer\.imageCopied"\), "success"\)/);
  assert.match(composer, /imageBlobAsPng/);
  assert.match(upload, /attachment\.uploadState = "uploading"/);
  assert.match(upload, /attachment\.uploadProgress = Math\.max\(0, Math\.min\(1, progress\)\)/);
  assert.match(transport, /requestJsonWithUploadProgress/);
  assert.doesNotMatch(transport, /onUploadProgress:/);
});

test("composer attachments own bounded horizontal overflow", () => {
  const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
  const horizontalOverflow = fs.readFileSync(new URL("../src/lib/horizontalOverflow.ts", import.meta.url), "utf8");
  assert.ok(composer.includes("v-horizontal-overflow"));
  assert.ok(composer.includes('@scroll="updateHorizontalOverflowFromEvent"'));
  assert.ok(composer.includes('@wheel="scrollHorizontalOverflow"'));
  assert.ok(composer.includes("contain: inline-size;"));
  assert.ok(composer.includes('data-overflow-start="false"][data-overflow-end="true"'));
  assert.ok(composer.includes("scrollbar-width: none;"));
  assert.ok(horizontalOverflow.includes("element.scrollLeft + event.deltaY"));
  assert.ok(horizontalOverflow.includes("new ResizeObserver"));
});

test("attachment drafts follow the active composer key in instance and board session switching", () => {
  const draft = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionAttachmentDraft.ts", import.meta.url), "utf8");
  const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
  const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
  assert.match(draft, /watch\(\(\) => toValue\(draftKey\)[\s\S]*const ready = restore\(nextDraftKey\);[\s\S]*options\.onRestore\?\.\(ready\)/);
  assert.match(draft, /activeDraftKey !== toValue\(draftKey\)/);
  assert.match(draft, /restoreRevision !== revision/);
  assert.match(panel, /useAiSessionAttachmentDraft\(newSessionAttachmentDraftKey\)/);
  assert.match(panel, /computed\(\(\) => selectedSession\.value\?\.id \|\| ""\)/);
  assert.match(board, /computed\(\(\) => selectedCard\.value\?\.session\.id \|\| ""\)/);
});

test("composer converts only long pure text pastes through the existing file attachment path", () => {
  const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
  assert.match(composer, /classifyAiSessionPastedText\(text, pastedTextSequence\.value \+ 1, props\.maxFileAttachmentBytes/);
  assert.match(composer, /if \(files\.length\) \{[\s\S]*event\.preventDefault\(\);[\s\S]*addFiles\(files\)/);
  assert.match(composer, /decision\.disposition === "inline"\) return/);
  assert.match(composer, /new globalThis\.File\(\[decision\.file\.text\]/);
  assert.match(composer, /addFiles\(\[file\], new Map/);
  assert.match(composer, /<FileText v-if="attachment\.textPresentation"/);
  assert.match(composer, /attachment\.textPresentation\.summary/);
  assert.match(composer, /sessions\.composer\.textLength/);
});

test("conversation detail renders retained image and file metadata without a UI attachment overlay", () => {
  const attachments = fs.readFileSync(new URL("../src/components/ai-session/AiSessionMessageAttachments.vue", import.meta.url), "utf8");
  const imageHover = fs.readFileSync(new URL("../src/components/ai-session/AiSessionImageHoverContent.vue", import.meta.url), "utf8");
  const imageCache = fs.readFileSync(new URL("../src/components/ai-session/attachmentImageCache.ts", import.meta.url), "utf8");
  const timeline = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTimelineView.vue", import.meta.url), "utf8");
  const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
  const floatingDock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
  const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
  const projection = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionConversationProjection.ts", import.meta.url), "utf8");
  assert.match(timeline, /turn\.userMessages/);
  assert.match(timeline, /class="ai-session-timeline-user-message"[\s\S]*?<article class="ai-session-timeline-message">[\s\S]*?<AiSessionMessageAttachments[\s\S]*?v-if="promptTurns\[virtualTurn\.index\]\.firstMessage\?\.attachments\?\.length && conversationSessionId"/);
  assert.match(timeline, /v-for="message in promptTurns\[virtualTurn\.index\]\.middleAdjustments"[\s\S]*?<AiSessionMessageAttachments[\s\S]*?v-if="message\.attachments\?\.length && conversationSessionId"/);
  assert.match(timeline, /v-if="promptTurns\[virtualTurn\.index\]\.lastAdjustment"[\s\S]*?<AiSessionMessageAttachments[\s\S]*?promptTurns\[virtualTurn\.index\]\.lastAdjustment\?\.attachments\?\.length && conversationSessionId"/);
  assert.match(attachments, /contentState === 'available'/);
  assert.match(attachments, /class="ai-session-message-images"/);
  assert.match(attachments, /\.ai-session-message-images \{[^}]*display: flex;[^}]*flex-wrap: wrap;[^}]*justify-content: flex-end;/);
  assert.match(attachments, /width: 64px; height: 64px/);
  assert.match(attachments, /object-fit: cover/);
  assert.match(attachments, /role="progressbar"/);
  assert.match(imageCache, /response\.headers\.get\("content-length"\)/);
  assert.match(imageCache, /MAX_INACTIVE_IMAGES = 48/);
  assert.match(attachments, /imageState\(attachment\)\.progress/);
  assert.doesNotMatch(attachments, /class="ai-session-message-attachment image"/);
  assert.match(attachments, /<AiSessionImagePreview/);
  assert.match(attachments, /<ContextMenuItem @select="copyImage\(attachment\)">/);
  assert.match(attachments, /navigator\.clipboard\.write/);
  assert.match(attachments, /showControlPlaneToast\(t\("sessions\.composer\.imageCopied"\), "success"\)/);
  assert.match(attachments, /attachment\.contentState === 'expired'/);
  assert.match(attachments, /'Expired' : 'Missing'/);
  assert.match(attachments, /ai-session-message-attachments-compact/);
  assert.match(attachments, /class="ai-session-message-attachment-pill image"/);
  assert.match(attachments, /height: 26px;[\s\S]*font-size: 13px/);
  assert.match(attachments, /width: 18px; height: 18px; flex: 0 0 18px/);
  assert.match(attachments, /sessions\.timeline\.image/);
  assert.match(attachments, /<AiSessionImageHoverContent :src="imageState\(attachment\)\.src"/);
  assert.match(imageHover, /class="ai-session-compact-image-tooltip border-0 p-0"/);
  assert.match(imageHover, /\.ai-session-compact-image-tooltip\) \{[^}]*padding: 0;/);
  assert.match(imageHover, /\.ai-session-compact-image-tooltip img \{[^}]*border-radius: inherit;/);
  assert.match(attachments, /<TooltipProvider v-if="compact" :delay-duration="200">/);
  assert.match(attachments, /<AiSessionImagePreview/);
  assert.match(panel, /:user-messages="displayedPromptSnapshot\.userMessages"/);
  assert.match(panel, /"userMessages" in turn\s*&& Array\.isArray\(turn\.userMessages\)/);
  assert.match(floatingDock, /:user-messages="promptUserMessages"/);
  assert.match(floatingDock, /function retainedPromptUserMessages[\s\S]*"userMessages" in turn && Array\.isArray\(turn\.userMessages\)/);
  assert.match(projection, /getAiSessionDetail/);
  assert.match(projection, /getAiSessionTurnBody/);
  assert.doesNotMatch(projection, /updatedAt[\s\S]{0,200}getAiSessionDetail/);
  assert.match(panel, /selectedConversationSession \|\| selectedSession/);
  assert.match(panel, /useAiSessionConversationProjection/);
  assert.doesNotMatch(panel, /session\.turns\s*=.*attachments/);
  assert.match(board, /useAiSessionConversationProjection/);
});

test("image preview is a transparent fitted pan-and-zoom canvas with bounded dragging", () => {
  const preview = fs.readFileSync(new URL("../src/components/ai-session/AiSessionImagePreview.vue", import.meta.url), "utf8");
  assert.match(preview, /:global\(\.ai-session-image-preview\) \{\s*-webkit-app-region: no-drag;/);
  assert.match(preview, /background: transparent/);
  assert.match(preview, /width: 100vw/);
  assert.match(preview, /height: 100dvh/);
  assert.match(preview, /:style="contentStyle"/);
  assert.match(preview, /maxWidth: "none"/);
  assert.match(preview, /transform: "none"/);
  assert.match(preview, /animation: "none"/);
  assert.match(preview, /transition: "none"/);
  assert.match(preview, /changeZoom\(-ZOOM_STEP\)/);
  assert.match(preview, /changeZoom\(ZOOM_STEP\)/);
  assert.match(preview, /MIN_VISIBLE_RATIO = 0\.2/);
  assert.match(preview, /setPointerCapture/);
  assert.match(preview, /Math\.abs\(deltaX\) > 3 \|\| Math\.abs\(deltaY\) > 3/);
  assert.match(preview, /clampPan\(dragStartPanX \+ deltaX, dragStartPanY \+ deltaY\)/);
  assert.match(preview, /@wheel="handleWheel"/);
  assert.doesNotMatch(preview, /ScrollArea|overflow: auto/);
  assert.match(preview, /common\.actions\.close/);
  assert.match(preview, /if \(dragMoved\) \{[\s\S]*ignoreStageClick = true/);
  assert.match(preview, /function handleStageClick[\s\S]*close\(\)/);
});

test("desktop runtime paths are limited to the control-plane local node", () => {
  const mentions = fs.readFileSync(new URL("../src/components/ai-session/useAiSessionMentions.ts", import.meta.url), "utf8");
  const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
  const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
  assert.match(mentions, /instance\.runtime\?\.type === "local"/);
  assert.match(mentions, /instance\.node\?\.labels\[CONTROL_PLANE_LOCAL_NODE_LABEL\] === "true"/);
  assert.match(board, /runtimePathAccess: desktopRuntimePathAccess\(card\.instance\)/);
  assert.match(panel, /runtimePathAccess: desktopRuntimePathAccess\(props\.instance\)/);
});

test("desktop preload exposes Electron's supported File path bridge", () => {
  const preload = fs.readFileSync(new URL("../../../apps/desktop-shell/src/preload.cjs", import.meta.url), "utf8");
  assert.match(preload, /webUtils/);
  assert.match(preload, /getPathForFile: \(file\) => webUtils\.getPathForFile\(file\)/);
});
