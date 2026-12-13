import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sourceRoot = new URL("../src/apps/control-plane/instance-detail/", import.meta.url);

test("repository environment matches detail actions without changing the tab toolbar trigger", async () => {
  const [environment, aiPanel, sessionPreview] = await Promise.all([
    readFile(new URL("RepositoryEnvironment.vue", sourceRoot), "utf8"),
    readFile(new URL("AiSessionPanel.vue", sourceRoot), "utf8"),
    readFile(new URL("SessionPreview.vue", sourceRoot), "utf8"),
  ]);

  assert.match(environment, /triggerAppearance\?: "toolbar" \| "detail" \| "menu"/);
  assert.match(environment, /<PopoverTrigger as-child>\s*<button[\s\S]*?<TooltipTrigger as-child>\s*<span class="repository-environment-trigger-content" :class="\{ 'control-plane-menu-item': triggerAppearance === 'menu' \}">/);
  assert.doesNotMatch(environment, /<TooltipTrigger as-child>\s*<PopoverTrigger as-child>/);
  assert.match(environment, /triggerAppearance === 'detail' && triggerBranchSummary[\s\S]*class="repository-environment-trigger-branch"/);
  assert.match(environment, /triggerAppearance === 'menu'[\s\S]*class="repository-environment-trigger-menu-branch">\{\{ triggerMenuLabel \}\}/);
  assert.match(environment, /<FolderGit2 :size="15" \/>/);
  assert.match(environment, /const triggerMenuLabel = computed\(\(\) => triggerBranchSummary\.value \|\| t\("repository\.environment\.title"\)\)/);
  assert.match(environment, /<TooltipContent side="bottom" :side-offset="8">\{\{ triggerLabel \}\}<\/TooltipContent>/);
  assert.match(environment, /canQuery\.value && \(open\.value \|\| props\.triggerAppearance === "detail" \|\| props\.triggerAppearance === "menu"\)/);
  assert.match(environment, /const triggerBranchSummary = computed\([\s\S]*head\.state === "branch"[\s\S]*head\.branch/);
  assert.match(environment, /\.repository-environment-trigger \{[^}]*border: 0;[^}]*background: transparent;/s);
  assert.match(environment, /\.repository-environment-trigger:hover,[\s\S]*?background: var\(--surface-hover\);[\s\S]*?color: var\(--text-strong\);/);
  assert.match(environment, /\.repository-environment-trigger-detail \{[^}]*width: auto;[^}]*min-width: 0;[^}]*max-width: min\(220px, 32vw\);[^}]*overflow: hidden;[^}]*border: 1px solid var\(--line-subtle\);[^}]*border-radius: 6px;[^}]*padding: 0 7px;/s);
  assert.match(environment, /\.repository-environment-trigger-detail:hover,[\s\S]*?border-color: var\(--focus-ring\);[^}]*background: var\(--surface-subtle\);[^}]*color: var\(--text\);/s);
  assert.match(environment, /\.repository-environment-trigger-detail \.repository-environment-trigger-content \{[^}]*width: 100%;[^}]*min-width: 0;[^}]*overflow: hidden;/s);
  assert.match(environment, /\.repository-environment-trigger-branch \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*font-size: 12px;[^}]*font-weight: 400;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s);
  assert.match(environment, /\.repository-environment-trigger-menu \{[^}]*width: 100%;[^}]*align-items: center;[^}]*justify-content: flex-start;[^}]*color: var\(--text\);[^}]*font-family: inherit;[^}]*font-size: 13px;[^}]*line-height: 20px;/s);
  assert.match(environment, /\.repository-environment-trigger-menu span \{[^}]*font-size: inherit;/s);
  assert.match(environment, /\.repository-environment-trigger-menu \.repository-environment-trigger-content \{[^}]*justify-content: flex-start;[^}]*min-width: 0;/s);
  assert.match(environment, /\.repository-environment-trigger-menu-branch \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;[^}]*max-width: min\(170px, 42vw\);[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s);
  assert.match(environment, /\.repository-environment-trigger-menu:hover,[\s\S]*?background: var\(--surface-hover\);[\s\S]*?color: var\(--control-plane-menu-hover-text\);/);
  assert.match(aiPanel, /<RepositoryEnvironment[\s\S]*?session-kind="ai-session"[\s\S]*?trigger-appearance="detail"/);
  assert.match(aiPanel, /<RepositoryEnvironment[\s\S]*?session-kind="ai-session"[\s\S]*?trigger-appearance="menu"/);

  const toolbarEnvironment = sessionPreview.match(/<RepositoryEnvironment[\s\S]*?\/>/)?.[0] || "";
  assert.match(toolbarEnvironment, /session-kind="app-session"/);
  assert.doesNotMatch(toolbarEnvironment, /trigger-appearance=/);
});
