import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const card = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionCard.vue", import.meta.url), "utf8");
const dock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionResult.vue", import.meta.url), "utf8");
const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
const message = fs.readFileSync(new URL("../src/components/ai-session/AiSessionStreamingMarkdown.vue", import.meta.url), "utf8");
const playback = fs.readFileSync(new URL("../src/components/ai-session/useMarkdownPlayback.ts", import.meta.url), "utf8");
const timeline = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTimelineView.vue", import.meta.url), "utf8");
const animatedText = fs.readFileSync(new URL("../src/components/ai-session/AiSessionAnimatedTextNode.vue", import.meta.url), "utf8");
const codeBlock = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCodeBlock.vue", import.meta.url), "utf8");
const markdownImage = fs.readFileSync(new URL("../src/components/ai-session/AiSessionMarkdownImage.vue", import.meta.url), "utf8");
const userMessageContent = fs.readFileSync(new URL("../src/components/ai-session/AiSessionUserMessageContent.vue", import.meta.url), "utf8");
const runtimeImage = fs.readFileSync(new URL("../src/components/ai-session/markdown-runtime-image.ts", import.meta.url), "utf8");
const markdownContent = fs.readFileSync(new URL("../../web-theme/MarkdownContent.vue", import.meta.url), "utf8");
const panelStyles = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
const markdownNode = fs.readFileSync(new URL("../src/components/ai-session/AiSessionMarkdownNode.vue", import.meta.url), "utf8");
const storyView = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

test("board, instance session cards, and selected details use the streaming Markdown view", () => {
  for (const source of [card, result]) {
    assert.match(source, /AiSessionStreamingMarkdown/);
    assert.match(source, /:is-latest=/);
  }
  for (const source of [dock, panel]) {
    assert.match(source, /AiSessionConversationContent/);
  }
  assert.match(conversation, /AiSessionResult/);
  assert.match(conversation, /:is-latest=/);
  assert.match(panel, /<AiSessionStreamingMarkdown/);
  assert.match(panel, /import AiSessionStreamingMarkdown from "\.\.\/\.\.\/\.\.\/components\/ai-session\/AiSessionStreamingMarkdown\.vue"/);
  assert.match(panel, /<AiSessionToolActivity/);
  assert.match(panel, /import AiSessionToolActivity from "\.\.\/\.\.\/\.\.\/components\/ai-session\/AiSessionToolActivity\.vue"/);
  assert.match(result, /v-if="displayContent"/);
  assert.doesNotMatch(result, /v-show="displayContent"/);
  assert.match(result, /useStreamingMessagesStore/);
});

test("selected session details use the streaming message view", () => {
  assert.match(panel, /AiSessionConversationContent/);
  assert.match(conversation, /AiSessionResult/);
  assert.match(result, /AiSessionStreamingMarkdown/);
  assert.match(message, /activeMessage\(props\.instanceId, props\.sessionId\)/);
  assert.match(message, /messageMatchesTurn\(message, \{ id: props\.turnId, providerTurnId: props\.providerTurnId \}\)/);
  assert.match(result, /streamingMessages\.activeMessage\(props\.instanceId, props\.session\.id\)/);
  assert.match(result, /messageMatchesTurn\(activeMessage, \{ id: props\.turnId, providerTurnId: props\.providerTurnId \}\)/);
  assert.match(result, /props\.isLatest/);
});

test("detail exposes an intent-aware shadcn return-to-latest control", () => {
  assert.match(panel, /<Button[\s\S]*?v-if="detailCanScroll && !isFollowingLatest"[\s\S]*?@click="followLatest"/);
  assert.match(panel, /keepFollowingAfterSend = detailScrollViewport[\s\S]*distanceFromBottom\(detailScrollViewport\) <= STREAMING_SCROLL_FOLLOW_THRESHOLD/);
  assert.match(panel, /if \(inConversation\) sendScroll\?\.jumpLatest\(\);\s*else sendScroll\?\.followLatest\(\);/);
  assert.match(panel, /sendScroll === scrollFollow && sendScroll\.isFollowing\(\)[\s\S]*?sendScroll\.notifyContentResize\(\);/);
  assert.match(panel, /<ChevronDown :size="17" \/>/);
  assert.match(panel, /new ResizeObserver\(\(\) => \{[\s\S]*!userDetailLayoutGuard\.isActive\(\)[\s\S]*scrollFollow\?\.notifyContentResize\(\)/);
  assert.match(panel, /createLayoutScrollAnchor/);
  assert.match(panel, /ref="detailBottomAnchorEl" class="session-ai-detail-bottom-anchor"/);
  assert.match(panel, /@layout-will-change="beginDetailLayoutAnchor"/);
  assert.match(panel, /@layout-committed="commitDetailLayoutAnchor"/);
  assert.match(panel, /function commitDetailLayoutAnchor\(\) \{[\s\S]*?detailLayoutAnchor\.commit\(\);[\s\S]*?scrollFollow\?\.notifyContentResize\(\);/);
  assert.match(timeline, /watch\(virtualTotalSize,[\s\S]*?emit\("layoutCommitted"\)/);
  assert.match(panel, /function pauseDetailScrollFollow\(event: WheelEvent \| TouchEvent\)[\s\S]*?scrollFollow\?\.pauseFollowing\(true\)/);
  assert.match(result, /onBeforeUpdate\([\s\S]*emit\("layoutWillChange", turnElement\.value\)/);
  assert.match(result, /onUpdated\([\s\S]*emit\("layoutCommitted", turnElement\.value\)/);
  assert.match(panel, /data-task-handoff-scroll-viewport/);
  assert.match(panel, /useAiSessionConversationProjection/);
  assert.match(panel, /onMounted\(\(\) => \{[\s\S]*if \(!detailScrollViewport\) observeDetailScroll\(\);/);
  assert.match(panel, /isFollowingLatest\.value = true;[\s\S]*isSmoothFollowingLatest\.value = false;[\s\S]*applyDetailSessionStartPosition\(\);/);
  assert.match(panel, /function applyDetailSessionStartPosition\(\) \{[\s\S]*?if \(effectiveTimelineViewMode\.value === "full"\) \{\s*scrollFollow\?\.jumpLatest\(\);\s*\} else \{\s*scrollFollow\?\.stopFollowing\(\);\s*viewport\.scrollTop = 0;\s*\}/);
  assert.match(panel, /enteringFullTimeline = value === "full"[\s\S]*await nextTick\(\);[\s\S]*scrollFollow\?\.jumpLatest\(\);[\s\S]*handleDetailScroll\(\);/);
});

test("streaming Markdown uses markstream pacing with independent character reveal", () => {
  assert.match(message, /useMarkdownPlayback\(sourceKey, receivedContent, sourceStreaming\)/);
  assert.match(playback, /const pacing = useSmoothMarkdownStream\(\{/);
  assert.match(playback, /minCharsPerSecond: 30/);
  assert.match(playback, /maxCommitFps: 30/);
  assert.match(message, /:smooth-streaming="false"/);
  assert.match(message, /:typewriter="false"/);
  assert.match(message, /:final="isFinal"/);
  assert.match(message, /:fade="false"/);
  assert.match(message, /activeCharacterAnimations\.value === 0/);
  assert.match(message, /text: AiSessionMarkdownNode/);
  assert.match(markdownNode, /<AiSessionAnimatedTextNode/);
  assert.match(animatedText, /new Intl\.Segmenter\(undefined, \{ granularity: "grapheme" \}\)/);
  assert.match(animatedText, /v-for="segment in pendingSegments"/);
  assert.match(animatedText, /:key="segment\.id"/);
  assert.match(animatedText, /const CHARACTER_FADE_MS = 240;/);
  assert.match(animatedText, /animation: ai-session-character-fade v-bind\(characterFadeDuration\) ease-out both/);
  assert.match(animatedText, /@animationend\.stop="settleSegment\(segment\.id\)"/);
  assert.match(animatedText, /function settlePendingSegments\(\)/);
  assert.match(animatedText, /settlePendingSegments\(\);\s*\n\s*settledContent\.value \+= value;/);
});

test("streaming Markdown link context menu only captures anchor context menus", () => {
  const menu = fs.readFileSync(new URL("../src/components/ai-session/MarkdownLinkContextMenu.vue", import.meta.url), "utf8");
  const captureSource = menu.slice(menu.indexOf("function captureContextMenu"), menu.indexOf("function handleLinkContextMenu"));
  assert.match(menu, /class="markdown-link-menu-host" @contextmenu\.capture="captureContextMenu" @contextmenu="handleLinkContextMenu"/);
  assert.match(menu, /event\.target instanceof Element \? event\.target\.closest\("a\[href\]"\)/);
  assert.match(menu, /<ContextMenuTrigger as-child :disabled="!target">/);
  assert.match(menu, /class="markdown-link-context-menu-item"/);
  assert.match(menu, /\.markdown-link-context-menu\.markdown-link-context-menu\s*\{[\s\S]*--ai-board-column-border[\s\S]*backdrop-filter: blur\(16px\) saturate\(1\.16\);/);
  assert.doesNotMatch(menu, /\.markdown-link-context-menu\.markdown-link-context-menu\s*\{[^}]*?(?:min-width|background|padding):/);
  assert.match(menu, /\.markdown-link-context-menu \.markdown-link-context-menu-item\s*\{[^}]*min-height: 32px;[^}]*border-radius: 6px;[^}]*padding: 6px 8px;[^}]*font-size: 13px;/);
  assert.match(menu, /target\.value = undefined;[\s\S]*if \(!href\) \{\s*return;/);
  assert.match(menu, /const classified = classifyMarkdownLink\(href, props\.repositoryContext\);[\s\S]*if \(classified\.kind === "unsupported"\) \{\s*return;\s*\}[\s\S]*target\.value = classified;/);
  assert.doesNotMatch(captureSource, /event\.(?:stopPropagation|preventDefault)\(\)/);
  assert.match(menu, /function handleLinkContextMenu\(event: MouseEvent\) \{\s*if \(!target\.value\) return;[\s\S]*event\.stopPropagation\(\);/);
  assert.match(menu, /<MarkdownFileOpenItems v-if="target.kind === 'file'"/);
  assert.doesNotMatch(message, /ContextMenuTrigger[\s\S]*@contextmenu="captureContextMenu"/);
});

test("reply and reasoning selections share the Markdown file actions and local access guard", () => {
  const component = name => fs.readFileSync(new URL(`../src/components/ai-session/${name}.vue`, import.meta.url), "utf8");
  const selection = component("AiSessionSelectionMenu");
  const items = component("MarkdownFileOpenItems");
  assert.match(result, /provide\(selectionFilesKey, computed\(\(\) => props\.fileLinks[\s\S]*emit\("openFile", href\)/);
  assert.match(result, /<AiSessionSelectionMenu/);
  assert.match(component("AiSessionActivityGroup"), /<AiSessionSelectionMenu/);
  assert.match(selection, /selectedFileTarget\(text\.value\)/);
  assert.match(selection, /v-if="files && target"[\s\S]*<MarkdownFileOpenItems/);
  assert.match(items, /props\.runtimePathAccess !== "desktop-local" \|\| !canRevealDesktopLocalPath\(\)/);
  assert.match(items, /resolveRuntimeFilePath\(props\.target\.path, props\.runtimeCwd\)/);
});

test("Story Markdown links open the embedded browser in the resource sidebar", () => {
  assert.match(message, /inject\(storyBrowserRequestKey, undefined\)/);
  assert.match(message, /function openBuiltinBrowser\(url: string\) \{\s*if \(openStoryBrowser\) \{\s*openStoryBrowser\(props\.instanceId, url\);[\s\S]*window\.dispatchEvent\(new CustomEvent\("task-handoff:open-markdown-browser"/);
  assert.match(message, /if \(isWebHref\(href\)\) \{\s*event\.preventDefault\(\);\s*if \(openStoryBrowser\) \{\s*openStoryBrowser\(props\.instanceId, href\);\s*return;\s*\}\s*void openExternalLink\(href\)/);
  assert.match(storyView, /"open-browser": \[instanceId: string, url: string\]/);
  assert.match(storyView, /provide\(storyBrowserRequestKey, \(instanceId, url\) => emit\("open-browser", instanceId, url\)\)/);
  assert.match(workbench, /<StoryView\b[^>]*@open-browser="openStoryEmbeddedBrowser"/);
  assert.match(workbench, /function openStoryEmbeddedBrowser\(instanceId: string, url\?: string\)[\s\S]*storyResourceTargetAiSessionId\.value[\s\S]*storyResourceTargetInstanceId\.value !== instanceId[\s\S]*storyResourceSidebar\.openBrowser\(instanceId, url\)/);
});

test("local session content forwards desktop path access to Markdown links", () => {
  const panelConversation = panel.match(/<AiSessionConversationContent[\s\S]*?\/>/)?.[0] || "";
  const dockConversation = dock.match(/<AiSessionConversationContent[\s\S]*?\/>/)?.[0] || "";
  assert.match(panelConversation, /:runtime-path-access="desktopRuntimePathAccess\(instance\)"/);
  assert.match(dockConversation, /:runtime-path-access="desktopRuntimePathAccess\(card\.instance\)"/);
  assert.match(conversation, /:runtime-path-access="runtimePathAccess"/);
  assert.match(timeline, /:runtime-path-access="runtimePathAccess"/);
  assert.match(result, /:runtime-path-access="runtimePathAccess"/);
});

test("session Markdown images resolve local files through the capability-gated runtime endpoint", () => {
  assert.match(message, /image: AiSessionMarkdownImage/);
  assert.match(message, /provide\(aiSessionMarkdownImageSrcKey/);
  assert.match(markdownImage, /inject\(aiSessionMarkdownImageSrcKey/);
  assert.match(runtimeImage, /runtimeFileContentUrl\(target, decodePath\(path\)\)/);
  assert.match(runtimeImage, /runtimeFilesSupported/);
  assert.match(userMessageContent, /:resolve-image-src="resolveImageSrc"/);
  assert.match(timeline, /:resolve-image-src="markdownImageSrc"/);
  assert.match(timeline, /:runtime-files-supported="runtimeFilesSupported"/);
  assert.match(conversation, /:runtime-files-supported="runtimeFilesSupported"/);
  assert.match(result, /:runtime-files-supported="runtimeFilesSupported"/);
  assert.match(panel, /supportsControlledInstanceRuntimeFiles\(props\.instance\.capabilities\)/);
  assert.match(panel, /:runtime-files-supported="supportsRuntimeFiles"/);
});

test("Markdown images open the shared zoomable preview", () => {
  assert.match(markdownContent, /imageClick:/);
  assert.match(markdownContent, /emit\("imageClick", \{ alt: image\.alt, src \}\)/);
  assert.match(userMessageContent, /@image-click="imagePreview = \$event"/);
  assert.match(userMessageContent, /<AiSessionImagePreview/);
  assert.match(message, /@click\.capture="handleMarkdownImageClick"/);
  assert.match(message, /function handleMarkdownImageClick/);
  assert.match(message, /imagePreview\.value = \{ alt: image\.alt, src \}/);
  assert.match(message, /<AiSessionImagePreview/);
});

test("static and streaming Markdown share the inline code preference without styling fenced code", () => {
  const styles = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const settings = fs.readFileSync(new URL("../src/apps/control-plane/settings/AppearanceSettingsSection.vue", import.meta.url), "utf8");
  assert.match(settings, /:model-value="inlineCodeStyle"[^>]*@update:model-value="saveInlineCodeStyle"/);
  assert.match(styles, /--markdown-inline-code-border: 0;/);
  assert.match(styles, /--markdown-inline-code-bg: color-mix\(in srgb, currentColor/);
  assert.match(styles, /:root\[data-inline-code-style="highlight"\] \{[^}]*--markdown-inline-code-font-size: 0\.93em;/);
  assert.match(styles, /:root\[data-inline-code-style="highlight"\] \{[^}]*--markdown-inline-code-bg: transparent;[^}]*--markdown-inline-code-color: color-mix\([^}]*--markdown-inline-code-padding: 0;/);
  const staticRule = markdownContent.match(/:deep\(code:not\(pre code\)\) \{([^}]+)\}/)?.[1];
  const streamingRule = message.match(/:deep\(\.inline-code\) \{([^}]+)\}/)?.[1];
  assert.match(staticRule, /border: var\(--markdown-inline-code-border,/);
  assert.match(streamingRule, /border: 0;/);
  for (const rule of [staticRule, streamingRule]) {
    assert.match(rule, /background: var\(--markdown-inline-code-bg/);
    assert.match(rule, /color: var\(--markdown-inline-code-color, inherit\)/);
    assert.match(rule, /font-size: var\(--markdown-inline-code-font-size, 0\.9em\);/);
    assert.match(rule, /padding: var\(--markdown-inline-code-padding/);
  }
  for (const parent of [panelStyles, card, dock]) {
    assert.doesNotMatch(parent, /:deep\(code\) \{|\.session-ai-(?:question|message) code \{/);
  }
});

test("streaming Markdown keeps the existing session typography, semantic colors, code blocks, and tables", () => {
  assert.match(message, /class="ai-session-streaming-markdown"/);
  assert.match(message, /--ms-text-body: 1em/);
  assert.match(message, /--ms-leading-body: 1\.55/);
  assert.match(message, /--ms-flow-codeblock-y: 0\.75em/);
  assert.match(message, /color: var\(--markdown-text-color, var\(--text, inherit\)\)/);
  assert.match(message, /--list-marker: var\(--markdown-text-color, var\(--text, currentColor\)\)/);
  assert.match(message, /--list-counter-marker: var\(--markdown-text-color, var\(--text, currentColor\)\)/);
  assert.match(message, /--blockquote-fg: var\(--markdown-muted-color, var\(--text-muted, currentColor\)\)/);
  assert.match(message, /--blockquote-border: var\(--markdown-border-color, var\(--line-strong, currentColor\)\)/);
  assert.match(message, /--hr-border: var\(--markdown-border-color, var\(--line, currentColor\)\)/);
  assert.match(message, /--link-color: var\(--markdown-link-color, currentColor\)/);
  assert.match(message, /:deep\(\.link-node\),[\s\S]*?:deep\(\.link-loading\),[\s\S]*?:deep\(\.footnote-link\)\s*\{\s*text-decoration: underline;/);
  assert.match(message, /--footnote-border: var\(--markdown-border-color, var\(--line, currentColor\)\)/);
  assert.match(result, /color: var\(--markdown-text-color, var\(--detail-activity-text\)\)/);
  assert.match(card, /\.ai-board-message \{[^}]*color: var\(--markdown-text-color, var\(--text\)\)/s);
  assert.match(panelStyles, /\.session-ai-message \{[^}]*color: var\(--markdown-text-color, var\(--text\)\)/s);
  assert.match(message, /setCustomComponents\(markdownScopeId/);
  assert.match(message, /text: AiSessionMarkdownNode/);
  assert.match(message, /code_block: AiSessionMarkdownNode/);
  assert.match(markdownNode, /node\.type === 'code_block'/);
  assert.match(markdownNode, /<AiSessionCodeBlock/);
  assert.match(markdownNode, /<AiSessionAnimatedTextNode/);
  assert.match(codeBlock, /renderCodeBlock/);
  assert.match(codeBlock, /handleMarkdownCodeCopy/);
  assert.match(codeBlock, /inject\(aiSessionMarkdownCodeToolsKey/);
  assert.doesNotMatch(codeBlock, /useI18n/);
  assert.match(message, /provide\(aiSessionMarkdownCodeToolsKey/);
  assert.match(result, /sessions\.markdown\.copy/);
  assert.match(codeBlock, /markdown-code-toolbar/);
  assert.match(codeBlock, /markdown-code-copy/);
  assert.match(codeBlock, /background: var\(--surface/);
  assert.match(codeBlock, /color: var\(--text/);
  assert.match(codeBlock, /background: var\(--surface-raised\)/);
  assert.match(message, /\.hljs-keyword/);
  assert.match(message, /:deep\(pre code\)/);
  assert.match(message, /:deep\(\.table-node-wrapper\)/);
  assert.match(message, /:deep\(\.table-node-wrapper\)\s*\{[\s\S]*padding: 4px;[\s\S]*box-shadow: none;/);
  assert.match(message, /scrollbar-gutter: auto/);
  assert.match(message, /:deep\(table\.table-node\)/);
  assert.match(message, /:deep\(table\.table-node\)\s*\{[\s\S]*border: 1px solid var\(--markdown-table-border[\s\S]*box-shadow: var\(--shadow-soft/);
  assert.match(message, /\.table-node th\)\s*\{[\s\S]*box-shadow: inset 0 -1px 0 var\(--markdown-table-border/);
  assert.match(message, /\.table-node tbody tr:nth-child\(even\)/);
  assert.match(message, /--markdown-table-hover-bg/);
});
