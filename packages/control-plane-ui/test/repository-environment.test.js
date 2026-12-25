import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../src/", import.meta.url);

async function source(path) {
  return readFile(new URL(path, root), "utf8");
}

test("AI and app session details share the session-scoped Environment entry", async () => {
  const [aiPanel, preview] = await Promise.all([
    source("apps/control-plane/instance-detail/AiSessionPanel.vue"),
    source("apps/control-plane/instance-detail/SessionPreview.vue"),
  ]);

  assert.match(aiPanel, /<RepositoryEnvironment[\s\S]*:session-id="selectedSession\.id"[\s\S]*session-kind="ai-session"/);
  assert.match(preview, /<RepositoryEnvironment[\s\S]*:session-id="activeRepositorySessionId"[\s\S]*session-kind="app-session"/);
  assert.doesNotMatch(`${aiPanel}\n${preview}`, /:execution-location=/);
});

test("Environment uses a portal popover and authoritative repository context", async () => {
  const [component, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(component, /PopoverContent/);
  assert.match(component, /context\.primaryAction/);
  assert.match(component, /context\.primaryAction !== 'review-changes' && context\.primaryAction !== 'resolve-conflicts'/);
  assert.match(component, /repository\.environment\.filesChanges/);
  assert.match(component, /repository\.environment\.worktree/);
  assert.match(component, /repository\.environment\.branch/);
  assert.match(component, /:global\(\[role="dialog"\]\.repository-environment-popover\),\s*:global\(\[role="dialog"\]\.repository-branches-popover\) \{[^}]*border: 1px solid var\(--line-strong\);[^}]*border-radius: var\(--radius\);[^}]*background: var\(--surface-inset\);[^}]*box-shadow: var\(--shadow-popover\);/s);
  assert.match(component, /:global\(\[role="dialog"\]\.repository-environment-popover\) \{[^}]*padding: 5px;/s);
  assert.match(component, /:global\(\[role="dialog"\]\.repository-branches-popover\) \{[^}]*padding: 5px;/s);
  assert.match(component, /\.repository-environment-trigger-detail \{[^}]*color: var\(--text-muted\);/);
  assert.match(component, /\.repository-environment-trigger-branch \{[^}]*color: inherit;/);
  assert.doesNotMatch(component, /executionLocation|<Laptop/);
  assert.match(repositoryApi, /\/instances\/\$\{encodeURIComponent\(target\.instanceId\)\}\/api\/\$\{sessionCollection\}\/\$\{encodeURIComponent\(target\.sessionId\)\}\/repository/);
  assert.match(repositoryApi, /safeParseResponse\(RepositoryWorktreesSchema/);
  assert.match(repositoryApi, /Restart the instance to load the current protocol/);
  const contextClient = repositoryApi.slice(repositoryApi.indexOf("export function getRepositoryContext"), repositoryApi.indexOf("export function getRepositoryWorktrees"));
  assert.doesNotMatch(contextClient, /[?&](cwd|path|repositoryRoot)=/);
});

test("Worktrees use opaque server ids and expose AI-session creation without cwd switching", async () => {
  const [environment, panel, tab, pane, sessions, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorktreesTab.vue"),
    source("apps/control-plane/instance-detail/SessionPaneContent.vue"),
    source("apps/control-plane/instance-detail/useActiveInstanceSessions.ts"),
    source("api/repository.ts"),
  ]);

  assert.match(environment, /page: "worktrees"/);
  assert.doesNotMatch(environment, /repository-worktrees-popover/);
  assert.match(tab, /<RepositoryWorktreesPanel/);
  assert.match(tab, /class="repository-worktrees-tab-surface"/);
  assert.match(pane, /session\.source\?\.page === 'worktrees'/);
  assert.match(sessions, /repository-worktrees:/);
  assert.match(sessions, /repository\.worktreesPanel\.title/);
  assert.match(panel, /repository\.worktreesPanel\.current/);
  assert.match(panel, /repository\.worktreesPanel\.managed/);
  assert.match(panel, /repository\.worktreesPanel\.dirty/);
  assert.match(panel, /repository\.worktreesPanel\.locked/);
  assert.match(panel, /repository\.environmentExtra\.associatedSessions/);
  assert.match(panel, /<DropdownMenuContent class="repository-worktree-menu"/);
  assert.match(panel, /repository\.worktreesPanel\.newHere/);
  assert.match(panel, /repository\.worktreesPanel\.search/);
  assert.match(
    panel,
    /<label class="repository-worktrees-search">[\s\S]*<Search :size="15" aria-hidden="true" \/>[\s\S]*<input v-model="searchQuery" type="search" :aria-label="t\('repository\.worktreesPanel\.search'\)" :placeholder="t\('repository\.worktreesPanel\.search'\)" \/>[\s\S]*<\/label>/,
  );
  assert.match(panel, /\.repository-worktrees-search \{[^}]*display: flex;[^}]*width: 100%;[^}]*min-height: 36px;[^}]*border: 1px solid var\(--line-subtle\);[^}]*border-radius: 8px;[^}]*background: var\(--surface-subtle\);/);
  assert.match(panel, /\.repository-worktrees-search:focus-within \{[^}]*border-color: var\(--focus-ring\);/);
  assert.match(panel, /\.repository-worktrees-search input \{[^}]*border: 0;[^}]*background: transparent;[^}]*font-size: 12px;/);
  assert.doesNotMatch(panel, /ControlPlaneInput/);
  assert.match(panel, /filteredWorktrees/);
  assert.match(panel, /<ScrollArea/);
  assert.match(panel, /<TooltipProvider :delay-duration="120">[\s\S]*<TooltipTrigger as-child>[\s\S]*<strong>\{\{ worktreeLabel\(worktree\) \}\}<\/strong>/);
  assert.match(panel, /<TooltipContent class="repository-worktree-tooltip" side="top" :side-offset="8">\{\{ worktreeTooltip\(worktree\) \}\}<\/TooltipContent>/);
  assert.doesNotMatch(panel, /<strong :title=/);
  assert.match(panel, /\.repository-worktree-title \{[^}]*display: flex;[^}]*align-items: center;/);
  assert.doesNotMatch(panel, /\.repository-worktree-title \{[^}]*flex-wrap/);
  assert.match(panel, /\.repository-worktree-title strong \{[\s\S]*overflow: hidden;[\s\S]*text-overflow: ellipsis;[\s\S]*white-space: nowrap/);
  assert.match(panel, /\.repository-worktree-title > :deep\(div\) \{[^}]*flex: 0 0 auto;[^}]*white-space: nowrap;/);
  assert.match(panel, /\.repository-worktree-title > :deep\(\.repository-worktree-kind\) \{[^}]*color: var\(--text\);/);
  assert.match(panel, /:global\(\.repository-worktree-tooltip\) \{[^}]*max-width: min\(480px, calc\(100vw - 24px\)\);[^}]*overflow-wrap: anywhere;/);
  assert.match(environment, /class="repository-environment-branch-summary" :title="branchSummary"/);
  assert.match(environment, /\.repository-environment-branch-summary \{[\s\S]*white-space: nowrap/);
  assert.match(panel, /repositoryContextId: worktrees\.value\.repositoryContextId/);
  assert.match(panel, /worktreeId: worktree\.id/);
  assert.doesNotMatch(panel, /workspaceSelection:[\s\S]*\b(cwd|path)\s*:/);
  assert.match(repositoryApi, /target\.sessionKind !== "ai-session"/);
});

test("managed worktree creation reuses the shared dialog without starting an AI session", async () => {
  const [panel, dialog, worktreesTab, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue"),
    source("apps/control-plane/instance-detail/NewWorktreeDialog.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorktreesTab.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(panel, /<NewWorktreeDialog/);
  assert.match(panel, /createRepositoryWorkspaceWorktree\(target\.value, \{ \.\.\.selection, expectedSnapshotId: snapshotId \}\)/);
  assert.match(panel, /const createSnapshotId = computed\(\(\) => branchesQuery\.data\.value\?\.snapshotId\)/);
  assert.match(dialog, /sessions\.panel\.newWorktreeDescription/);
  assert.match(dialog, /value="existing-branch"/);
  assert.match(dialog, /value="new-branch"/);
  assert.doesNotMatch(panel, /createMessage|createRepositoryWorktreeAiSession/);
  assert.match(panel, /\.repository-worktree-directory \{[\s\S]*border: 1px solid var\(--line\);[\s\S]*background: var\(--surface-raised\)/);
  assert.match(panel, /\.repository-worktree-list \{[\s\S]*display: grid;/);
  assert.match(panel, /\.repository-worktree-row \+ \.repository-worktree-row \{[\s\S]*border-top: 1px solid var\(--line\)/);
  assert.match(panel, /\.repository-worktree-row\[data-current="true"\] \.repository-worktree-title strong \{[\s\S]*color: var\(--repository-current-text, var\(--brand-accent\)\)/);
  // Workspace routes and the v0.0.21 fallback live in @task-handoff/control-plane-client
  // (covered by its repository-api tests); the UI must delegate instead of re-implementing them.
  assert.match(repositoryApi, /createControlPlaneClient\(repositoryTransport\)\.repository/);
  assert.match(repositoryApi, /controlPlaneRepository\.createWorktree\(target, input\)/);
  assert.doesNotMatch(panel, /worktree:\s*\{[^}]*\b(path|cwd)\s*:/);
  assert.match(worktreesTab, /props\.session\.source\?\.aiAgent/);
  assert.match(worktreesTab, /agent === "codex" \|\| agent === "claude"/);
});

test("worktree rows keep a single-line title, hover details, and pinned row actions", async () => {
  const panel = await source("apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue");

  assert.match(panel, /\.repository-worktree-row \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/);
  assert.match(panel, /\.repository-worktree-row \{[^}]*padding: 10px 12px;/);
  assert.match(panel, /\.repository-worktree-row \{[^}]*align-items: center;/);
  assert.doesNotMatch(panel, /\.repository-worktree-row \{[^}]*min-height/);
  assert.match(panel, /\.repository-worktree-icon \{[^}]*align-self: center;/);
  assert.match(panel, /\.repository-worktree-icon \{[^}]*color: var\(--brand-accent\);/);
  assert.doesNotMatch(panel, /\.repository-worktree-icon \{[^}]*color: var\(--brand-accent-muted\)/);
  assert.match(panel, /<div class="repository-worktree-identity">[\s\S]*<div class="repository-worktree-copy">[\s\S]*<div class="repository-worktree-title">[\s\S]*<div v-if="worktreeHasSummary\(worktree\)" class="repository-worktree-summary">[\s\S]*<div class="repository-worktree-row-actions">/);
  assert.match(panel, /<div class="repository-worktree-title">[\s\S]*<TooltipTrigger as-child>[\s\S]*<strong>\{\{ worktreeLabel\(worktree\) \}\}<\/strong>[\s\S]*<Badge variant="secondary" class="repository-worktree-kind">\{\{ worktreeKindLabel\(worktree\) \}\}<\/Badge>/);

  assert.match(panel, /return commit \? `\$\{label\} · \$\{commit\}` : label;/);
  assert.doesNotMatch(panel, /<code v-if="worktreeCommit\(worktree\)"/);

  assert.match(panel, /function worktreeHasSummary\(worktree: RepositoryWorktree\) \{[\s\S]*?activeSessionCount\(worktree\) > 0 \|\| worktree\.dirty \|\| worktree\.locked \|\| worktree\.prunable/);
  for (const state of ["dirty", "locked", "prunable"]) {
    assert.match(panel, new RegExp(`class="repository-worktree-summary-item"[^>]*>[\\s\\S]*?repository\\.worktreesPanel\\.${state}`));
  }
  assert.match(panel, /<span v-if="activeSessionCount\(worktree\)" class="repository-worktree-summary-item">[\s\S]*repository\.environmentExtra\.associatedSessions/);

  assert.match(panel, /\.repository-worktree-summary \{[^}]*display: flex;[^}]*flex-wrap: wrap;[^}]*gap: 4px 12px;/);
  assert.match(panel, /\.repository-worktree-summary-item \{[^}]*display: flex;[^}]*font-size: 12px;/);
  assert.match(panel, /\.repository-worktree-summary-item\[data-state="warning"\] \{[^}]*color: var\(--status-warning\);/);
  assert.match(panel, /\.repository-worktree-warning \{[^}]*grid-column: 1 \/ -1;/);
  assert.match(panel, /\.repository-worktree-start-composer \{[^}]*grid-column: 1 \/ -1;/);
  assert.match(panel, /\.repository-worktree-row-actions \{[^}]*grid-column: 2;[^}]*grid-row: 1;/);

  const responsiveBlock = panel.slice(panel.indexOf("@container repository-worktrees"), panel.indexOf(".repository-worktree-spin"));
  assert.doesNotMatch(responsiveBlock, /repository-worktree-row-actions|repository-worktree-summary/);
  assert.doesNotMatch(panel, /@media \(max-width: 720px\)/);
});

test("new-session worktree dialog restores branch selection and detached checkout semantics", async () => {
  const [panel, dialog, branchPicker] = await Promise.all([
    source("apps/control-plane/instance-detail/AiSessionPanel.vue"),
    source("apps/control-plane/instance-detail/NewWorktreeDialog.vue"),
    source("apps/control-plane/instance-detail/NewWorktreeBranchPicker.vue"),
  ]);

  assert.match(panel, /<NewWorktreeDialog/);
  assert.match(dialog, /ToggleGroupItem value="existing-branch"/);
  assert.match(dialog, /ToggleGroupItem value="new-branch"/);
  assert.match(dialog, /id="new-worktree-existing-branch"[\s\S]*v-model="branchName"[\s\S]*selectable-only/);
  assert.match(dialog, /id="new-worktree-start-ref"[\s\S]*v-model="startRef"[\s\S]*:branches="branches"/);
  assert.match(branchPicker, /\(!props\.selectableOnly \|\| branch\.worktreeSelectable\)/);
  assert.match(branchPicker, /showDetached && node\.branch\.worktreeCheckout === 'detached'/);
  assert.match(branchPicker, /\.new-worktree-search \{[^}]*margin-bottom: 4px;[^}]*padding: 0 8px 4px;/);
  assert.match(dialog, /newWorktreeDetachedDescription/);
  assert.match(panel, /\{ mode: "worktree", branch: newSessionManagedWorktreeBranch\.value \}/);
  assert.match(panel, /\|\| newSessionManagedWorktreeBranch\.value[\s\S]*\? undefined/);
  assert.match(panel, /createRepositoryWorkspaceWorktree\([\s\S]*newSessionWorktreeId\.value = created\.worktreeId/);
  assert.match(panel, /Compatibility for v0\.0\.21:[\s\S]*error instanceof ApiError && error\.status === 404[\s\S]*newSessionCreateNewWorktree\.value = selection\.mode === "new-branch"/);
});

test("managed worktree removal is workspace-scoped, confirmed, non-force, and retains the branch", async () => {
  const [panel, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(panel, /canManageWorktrees = computed\(\(\) => true\)/);
  assert.match(panel, /removeRepositoryWorkspaceWorktree\(target\.value/);
  assert.match(panel, /repository\.worktreeRemoveDescription/);
  assert.match(panel, /confirm: true/);
  assert.match(panel, /expectedSnapshotId: worktrees\.value\.snapshotId/);
  assert.match(panel, /worktree\.removeBlockers/);
  assert.match(repositoryApi, /\/worktrees\/remove/);
  assert.doesNotMatch(`${panel}\n${repositoryApi}`, /\bforce\s*:/);
});

test("branch selector groups, searches, tracks, checks out, and safely deletes server branches", async () => {
  const [environment, panel, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("apps/control-plane/instance-detail/RepositoryBranchesPanel.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(environment, /repository-branches-popover/);
  assert.match(panel, /repository\.branchesPanel\.search/);
  assert.match(panel, /repository\.branchesPanel\.remote/);
  assert.match(panel, /\.repository-branches-panel \{ display: flex;[\s\S]*flex-direction: column;[\s\S]*overflow: hidden/);
  assert.match(panel, /\.repository-branch-groups \{[\s\S]*flex: 1 1 auto;[\s\S]*min-height: 0;[\s\S]*overflow-y: auto/);
  assert.match(panel, /scrollbar-gutter: stable/);
  assert.match(panel, /buildBranchTree\(filteredLocal\.value, "local"\)/);
  assert.match(panel, /buildBranchTree\(filteredRemote\.value, "remote"\)/);
  assert.match(panel, /branch\.name\.split\("\/"\)/);
  assert.match(panel, /aria-expanded="node\.expanded"/);
  assert.match(panel, /:title="node\.branch\.name"/);
  assert.match(panel, /repository-branch-folder-count/);
  assert.match(panel, /countBranchLeaves\(node\)/);
  assert.match(panel, /width: `calc\(100% - \$\{inset \+ 2\}px\)`/);
  assert.match(panel, /repository-branch-row\[data-current="true"\] \.repository-branch-name \{ color: var\(--repository-current-text, var\(--brand-accent\)\); \}/);
  assert.doesNotMatch(panel, /repository-branch-row\[data-current="true"\][^{]*\{[^}]*box-shadow/);
  assert.match(panel, /\.repository-branch-row\.remote \{ min-height: 34px; \}/);
  assert.match(panel, /\.repository-branch-row\.remote \.repository-branch-select \{ padding-block: 3px; \}/);
  assert.match(panel, /Boolean\(normalizedSearch\.value\) \|\| !collapsedFolders\.value\.has\(node\.id\)/);
  assert.match(panel, /currentChangeCount/);
  assert.match(panel, /checkedOutWorktreeIds/);
  assert.match(panel, /remoteTrackingRef: trackingTarget\.value!\.name/);
  assert.match(panel, /confirm: true/);
  assert.match(panel, /repository\.branchesPanel\.deleteDescription/);
  assert.match(panel, /queryClient\.setQueryData\(\["repository-context"/);
  assert.match(repositoryApi, /mutateRepositoryBranches\(target, "checkout"/);
  assert.match(repositoryApi, /mutateRepositoryBranches\(target, "tracking"/);
  assert.match(repositoryApi, /mutateRepositoryBranches\(target, "delete"/);
  assert.doesNotMatch(`${panel}\n${repositoryApi}`, /\bforce\s*:/);
});

test("Repository workspace opens as a session tab with a floating searchable file tree", async () => {
  const [environment, workspace, workspaceFileList, workspaceTab, sessionState, tree, picker, repositoryApi, fileEditor, sourceLanguage] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspaceFileList.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspaceTab.vue"),
    source("apps/control-plane/instance-detail/useActiveInstanceSessions.ts"),
    source("apps/control-plane/instance-detail/RepositoryFileTree.vue"),
    source("apps/control-plane/instance-detail/RepositoryFilePicker.vue"),
    source("api/repository.ts"),
    source("apps/control-plane/instance-detail/RepositoryFilePreview.vue"),
    source("components/source-code/sourceLanguage.ts"),
  ]);

  assert.match(environment, /function repositoryWorkspaceTarget\(extra: Omit<RepositoryWorkspaceTabTarget, "cwdFolderId" \| "sessionId" \| "sessionKind">\) \{[\s\S]*\.\.\.\(props\.cwdFolderId \? \{ cwdFolderId: props\.cwdFolderId \} : \{\}\)/);
  assert.match(environment, /emit\("openWorkspace", repositoryWorkspaceTarget\(\{ initialView: view \}\)\)/);
  assert.match(environment, /emit\("openWorkspace", repositoryWorkspaceTarget\(\{\s*aiAgent: props\.aiAgent,[\s\S]*page: "worktrees",/);
  assert.match(workspaceTab, /<RepositoryWorkspace[\s\S]*:context="contextQuery\.data\.value"/);
  assert.match(workspaceTab, /<RepositoryWorkspace\s[^>]*:key="workspaceKey"/);
  assert.match(workspaceTab, /workspaceKey = computed\(\(\) => JSON\.stringify\(\[props\.instanceId, sessionKind\.value, sessionId\.value\]\)\)/);
  assert.match(workspaceTab, /@open-changes="openWorkspaceFromPane"/);
  assert.match(workspaceTab, /function openWorkspaceFromPane\(target: \{[\s\S]*\.\.\.\(cwdFolderId\.value \? \{ cwdFolderId: cwdFolderId\.value \} : \{\}\)/);
  assert.doesNotMatch(workspaceTab, /dialogOpen|open-dialog|open-tab/);
  assert.doesNotMatch(workspace, /repository\.workspace\.(?:openDialog|returnTab|openWindow)/);
  assert.match(sessionState, /kind: "repository"/);
  assert.match(sessionState, /function openRepositoryWorkspace\(target: RepositoryWorkspaceTabTarget\)/);
  assert.match(workspace, /RepositoryFileTree/);
  assert.match(workspace, /<RepositoryFilePicker/);
  const navigation = await source("apps/control-plane/file-manager/FileManagerNavigation.vue");
  assert.match(navigation, /class="repository-workspace-path"/);
  assert.match(navigation, /v-for="\(segment, index\) in breadcrumbSegments"[\s\S]*<slot v-if="index" name="separator"/);
  assert.match(workspace, /<RepositoryFilePicker\s+:open="openBreadcrumbIndex === index"[\s\S]*class="repository-workspace-path-separator"[\s\S]*<ChevronRight/);
  assert.match(workspace, /updateBreadcrumbPicker\(index, breadcrumbSegments\[index - 1\], \$event\)/);
  assert.match(navigation, /@wheel="scrollBreadcrumb"/);
  assert.match(navigation, /element\.scrollLeft \+= event\.deltaY/);
  assert.match(navigation, /scrollbar-width: none/);
  assert.match(navigation, /data-collapsed/);
  assert.match(navigation, /:data-picker-open="openBreadcrumbIndex === undefined \? undefined : 'true'"/);
  assert.match(navigation, /:data-expanded="breadcrumbExpanded \? 'true' : undefined"/);
  assert.match(navigation, /@mouseenter="setBreadcrumbExpanded\(true\)"/);
  assert.match(navigation, /@mouseleave="setBreadcrumbExpanded\(false\)"/);
  assert.match(navigation, /@focusin="setBreadcrumbExpanded\(true\)"/);
  assert.match(navigation, /function setBreadcrumbExpanded\(next: boolean\)/);
  assert.match(navigation, /repository-workspace-path\[data-expanded\] \.repository-workspace-path-segment\[data-collapsed="true"\]/);
  assert.doesNotMatch(navigation, /repository-workspace-path:hover/);
  assert.doesNotMatch(navigation, /:has\(\.repository-workspace-path-segment:focus-visible\)/);
  assert.match(navigation, /function updateBreadcrumbCollapse\(\) \{/);
  assert.match(navigation, /measureBreadcrumbLabel/);
  assert.match(navigation, /const fullWidth = widths\.reduce\(\(total, width\) => total \+ width, 0\) \+ lastIndex \* BREADCRUMB_SEPARATOR_WIDTH;/);
  assert.match(navigation, /if \(nextWidth \+ tailWidth > available\) break;/);
  assert.match(navigation, /function isCollapsedBreadcrumb\(index: number\) \{[\s\S]*?index >= first && index < breadcrumbSegments\.value\.length - 1/);
  assert.match(navigation, /:data-collapsed-first="isCollapsedBreadcrumbFirst\(index\) \? 'true' : undefined"/);
  assert.match(navigation, /\[data-collapsed="true"\]\[data-collapsed-first="true"\]::after \{ content: "\.\.\.";/);
  assert.match(navigation, /\.repository-workspace-path:not\(\[data-expanded\]\):not\(\[data-picker-open\]\) \.repository-workspace-path-segment\[data-current="true"\] \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; \}/);
  const expandedBreadcrumbRule = navigation.match(/\[data-picker-open\] \.repository-workspace-path-segment\[data-collapsed="true"\],[\s\S]*?\{([^}]*)\}/);
  assert.ok(expandedBreadcrumbRule, "collapsed breadcrumb group must expand on hover");
  assert.doesNotMatch(expandedBreadcrumbRule[1], /background/);
  assert.match(workspace, /searchRuntimeFiles\(target\.value, path, value\.trim\(\), 100/);
  assert.match(workspace, /function flattenLoadedDirectories/);
  assert.match(workspace, /function revealDirectory/);
  assert.doesNotMatch(workspace, /repository-workspace-sidebar|startSidebarResize|sidebarWidth/);
  assert.match(picker, /<Popover[\s\S]*<ScrollArea type="always" :horizontal="false"/);
  assert.match(picker, /--reka-popover-content-available-height/);
  assert.doesNotMatch(picker, /repository-file-picker-popover\) \{[^}]*height:/);
  assert.match(picker, /\.repository-file-picker \{[^}]*max-height: min\(\d+px, var\(--reka-popover-content-available-height/);
  assert.match(workspaceFileList, /repository\.workspace\.explorer/);
  assert.match(workspace, /<DropdownMenuItem v-if="gitBacked" @select="openChangesReview">/);
  assert.match(workspace, /emit\("openChanges", \{ initialView: "changes", page: "changes-review"/);
  assert.match(workspace, /<RepositoryFilePreview :content="activeTab\.content" :line="activeTab\.line" :path="activeTab\.path"/);
  assert.doesNotMatch(workspace, /<textarea|writeRepositoryFile|saveFile\(|activeTab\.draft/);
  assert.match(fileEditor, /<ScrollArea type="auto" :horizontal="!wrapped"/);
  assert.match(fileEditor, /data-orientation="horizontal"[^{}]+data-task-handoff-scroll-viewport[^{}]+\{ height: calc\(100% - /);
  assert.match(fileEditor, /white-space: pre-wrap; overflow-wrap: anywhere/);
  assert.match(fileEditor, /content: attr\(data-line\); position: sticky; left: 0;[^}]*user-select: none/);
  assert.match(fileEditor, /cursor: text; -webkit-user-select: text; user-select: text/);
  assert.doesNotMatch(fileEditor, /measureLineHeight|lineNumberSequence|contenteditable/);
  assert.match(sourceLanguage, /tsx: "typescript"/);
  assert.doesNotMatch(workspace, /stageRepositoryPaths|unstageRepositoryPaths|discardRepositoryWorktree|commitRepositoryIndex/);
  assert.doesNotMatch(workspace, /repository-workspace-tabs|role="tablist"|data-repository-tab/);
  assert.doesNotMatch(workspace, /repository-workspace-editor > header/);
  assert.match(workspace, /\.repository-workspace-content \{[^}]*width: 100%;[^}]*height: 100%;/);
  assert.match(workspace, /\.repository-workspace-main \{[^}]*grid-template-rows: minmax\(0, 1fr\)/);
  assert.match(tree, /export type RepositoryFileTreeNode/);
  assert.match(tree, /emit\("toggle", node\)/);
  assert.match(repositoryApi, /getRuntimeFileDirectory/);
  assert.match(repositoryApi, /getRuntimeFile/);
  assert.match(repositoryApi, /searchRuntimeFiles/);
  assert.match(repositoryApi, /getRepositoryDiff/);
});

test("Repository file and directory failures preserve the file tree", async () => {
  const [workspace, fileList] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspaceFileList.vue"),
  ]);
  const openFile = workspace.slice(workspace.indexOf("async function openFile"), workspace.indexOf("watch(\n  [() => props.initialFileRequestId"));
  const toggleDirectory = workspace.slice(workspace.indexOf("async function toggleDirectory"), workspace.indexOf("function flattenLoadedDirectories"));

  assert.match(fileList, /<RepositoryErrorNotice v-else-if="workspaceLoadError"/);
  assert.match(fileList, /<template v-else>[\s\S]*directoryLoadError[\s\S]*<RepositoryFileTree/);
  assert.match(workspace, /currentFilePath = computed\(\(\) => openingFilePath\.value \|\| activeTab\.value\?\.path \|\| fileOpenError\.value\?\.path/);
  assert.match(workspace, /<section v-if="fileOpenError" class="repository-workspace-editor repository-workspace-file-error">[\s\S]*RepositoryErrorNotice/);
  assert.doesNotMatch(workspace, /repository-workspace-file-error">\s*<header/);
  assert.match(workspace, /<section v-else-if="activeTab" class="repository-workspace-editor">/);
  assert.match(openFile, /fileOpenError\.value = \{ path: entry\.path, error \}/);
  assert.doesNotMatch(openFile, /workspaceLoadError/);
  assert.match(toggleDirectory, /directoryLoadError\.value = \{ path: entry\.path, error \}/);
  assert.doesNotMatch(toggleDirectory, /workspaceLoadError/);
});

test("Repository file content shows a loading state while the file is fetched", async () => {
  const workspace = await source("apps/control-plane/instance-detail/RepositoryWorkspace.vue");
  const openFile = workspace.slice(workspace.indexOf("async function openFile"), workspace.indexOf("function selectTab("));
  const selectTab = workspace.slice(workspace.indexOf("function selectTab("), workspace.indexOf("watch(\n  [() => props.initialFileRequestId"));

  assert.match(
    workspace,
    /<section v-else-if="openingFilePath" class="repository-workspace-editor repository-workspace-file-loading">[\s\S]*repository-workspace-spin[\s\S]*repository\.workspace\.fileLoading[\s\S]*\{\{ openingFilePath \}\}/,
  );
  assert.match(openFile, /openingFilePath\.value = entry\.path;[\s\S]*await getRuntimeFile/);
  assert.match(openFile, /finally \{[\s\S]*if \(revision === fileOpenRevision\) openingFilePath\.value = undefined;/);
  assert.match(selectTab, /openingFilePath\.value = undefined;/);
  assert.match(workspace, /\.repository-workspace-file-loading-body \{ align-items: center; justify-content: center;/);
});

test("Repository folders show loading states while switching and expanding", async () => {
  const [workspace, fileList, tree] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspaceFileList.vue"),
    source("apps/control-plane/instance-detail/RepositoryFileTree.vue"),
  ]);
  assert.match(workspace, /:directory-loading="Boolean\(loadingDirectoryPath\)"/);
  assert.match(workspace, /:loading="loadingWorkspace \|\| Boolean\(loadingDirectoryPath\) \|\| searchLoading"/);
  assert.match(workspace, /loading: entry\.traversable && loadingDirectoryPaths\.value\.has\(entry\.path\)/);
  assert.match(fileList, /directoryLoading \? "repository\.workspace\.directoryLoading"/);
  assert.match(tree, /LoaderCircle v-if="node\.loading" class="repository-file-tree-spin"/);
});

test("Repository workspace is tab-only and has no independent-window route", async () => {
  const [app, workspace] = await Promise.all([
    source("App.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
  ]);

  assert.doesNotMatch(app, /RepositoryWorkspacePage|isRepositoryWorkspaceRoute|repository-workspace/);
  assert.doesNotMatch(workspace, /openInNewWindow|openRepositoryWorkspaceWindow|repository\.workspace\.openWindow/);
  assert.doesNotMatch(workspace, /Unsaved drafts remain in this window/);
  assert.doesNotMatch(workspace, /BroadcastChannel|repositoryInvalidationChannelName/);
  assert.match(workspace, /watch\(\(\) => `\$\{props\.instanceId\}:\$\{props\.sessionKind\}:\$\{props\.sessionId\}`,[\s\S]*\{ immediate: true \}\)/);
  assert.doesNotMatch(workspace, /standalone|embedded\?|open: boolean/);
});

test("Repository file actions keep previews read-only and refresh stale server content", async () => {
  const [workspace, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(workspace, /repository\.fileManager\.newTitle/);
  assert.match(workspace, /repository\.fileManager\.renameTitle/);
  assert.match(workspace, /repository\.fileManager\.deleteTitle/);
  assert.match(workspace, /confirm: true/);
  assert.match(workspace, /refreshOpenFile\(tab\)/);
  assert.match(workspace, /Object\.assign\(tab, await getRuntimeFile\(target\.value, tab\.path\)\)/);
  assert.doesNotMatch(workspace, /draft|staleServer|writeRepositoryFile/);
  assert.match(repositoryApi, /postUrlData<RuntimeFileMutationResult>\(`\$\{runtimeFileBasePath\(target\)\}\/files`/);
  assert.match(repositoryApi, /putUrlData<RuntimeFileMutationResult>/);
  assert.match(repositoryApi, /\/files\/rename/);
  assert.match(repositoryApi, /deleteUrlData<RuntimeFileMutationResult>/);
});

test("Changes review owns versioned stage, unstage, and discard mutations", async () => {
  const [review, workspace, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryChangesReviewTab.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(review, /expectedVersion: entry\.version/);
  assert.match(review, /stageRepositoryPaths\(target\.value/);
  assert.match(review, /unstageRepositoryPaths\(target\.value/);
  assert.match(review, /discardRepositoryWorktree\(target\.value/);
  assert.match(review, /confirm: true/);
  assert.match(review, /if \(result\.changes\) changes\.value = result\.changes/);
  assert.match(review, /queryClient\.setQueryData\(\["repository-context"/);
  assert.doesNotMatch(workspace, /stageRepositoryPaths|unstageRepositoryPaths|discardRepositoryWorktree|commitRepositoryIndex/);
  assert.match(repositoryApi, /"index\/stage"/);
  assert.match(repositoryApi, /"index\/unstage"/);
  assert.match(repositoryApi, /"discard\/worktree"/);
  assert.match(repositoryApi, /"discard\/all-tracked"/);
  assert.match(repositoryApi, /"commits"/);
});

test("Repository delivery follows the server primary action and uses explicit non-force operations", async () => {
  const [environment, delivery, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("apps/control-plane/instance-detail/RepositoryDeliveryDialog.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(environment, /runPrimaryAction\(context\.primaryAction\)/);
  assert.match(environment, /deliveryOpen\.value = true/);
  assert.match(delivery, /context\.primaryAction === 'publish-branch'/);
  assert.match(delivery, /context\.primaryAction === 'push'/);
  assert.match(delivery, /context\.primaryAction === 'pull'/);
  assert.match(delivery, /context\.primaryAction === 'diverged'/);
  assert.match(delivery, /context\.primaryAction === 'up-to-date'/);
  assert.match(delivery, /confirmSetUpstream: true as const/);
  assert.match(delivery, /repository\.delivery\.explicitRefspec/);
  assert.match(delivery, /repository\.delivery\.ffOnly/);
  assert.match(delivery, /repository\.delivery\.noMerge/);
  assert.match(delivery, /repository\.delivery\.divergedHint/);
  assert.match(delivery, /fetchRepositoryRemote/);
  assert.match(delivery, /queryClient\.setQueryData\(\["repository-context"/);
  assert.match(delivery, /<RepositoryErrorNotice v-if="errorCause"/);
  assert.doesNotMatch(`${delivery}\n${repositoryApi}`, /\bforce\s*:/);
  assert.match(repositoryApi, /mutateRepositoryDelivery\(target, "fetch"/);
  assert.match(repositoryApi, /mutateRepositoryDelivery\(target, "pull"/);
  assert.match(repositoryApi, /mutateRepositoryDelivery\(target, "publish"/);
  assert.match(repositoryApi, /mutateRepositoryDelivery\(target, "push"/);
});

test("Repository UI preserves edge states and structured recovery guidance", async () => {
  const [environment, availabilityPresentation, worktrees, workspace, reviewCard, delivery, errorNotice, errorPresentation, apiClient] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("apps/control-plane/instance-detail/repositoryAvailability.ts"),
    source("apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("apps/control-plane/instance-detail/RepositoryChangeDiffCard.vue"),
    source("apps/control-plane/instance-detail/RepositoryDeliveryDialog.vue"),
    source("apps/control-plane/instance-detail/RepositoryErrorNotice.vue"),
    source("apps/control-plane/instance-detail/repositoryErrorPresentation.ts"),
    source("api/client.ts"),
  ]);

  for (const availability of ["session-not-found", "session-inactive", "cwd-missing", "cwd-inaccessible", "git-unavailable", "not-worktree"]) {
    assert.match(availabilityPresentation, new RegExp(`"${availability}"`));
  }
  assert.match(environment, /repositoryAvailabilityMessage\(context\.value\?\.availability, t\)/);
  assert.match(environment, /connectionStatus !== 'online'/);
  assert.match(environment, /repository\.environment\.detachedNotice/);
  assert.match(environment, /repository\.environment\.unbornNotice/);
  assert.match(worktrees, /session-occupied/);
  assert.match(worktrees, /repository\.worktreesPanel\.blockers\.prunable/);
  assert.match(reviewCard, /repository\.diff\.binary/);
  assert.match(reviewCard, /repository\.diff\.binaryHint/);
  assert.match(reviewCard, /repository\.diff\.truncatedBytes/);
  assert.match(delivery, /Credentials are never entered in this UI|RepositoryErrorNotice/);
  assert.match(workspace, /repository-file-action-dialog[^}]*background: hsl\(var\(--background\)\)/);
  assert.match(delivery, /repository-delivery-dialog[^}]*background: hsl\(var\(--background\)\)/);
  assert.doesNotMatch(`${workspace}\n${delivery}`, /background: var\(--background\)/);
  assert.match(errorNotice, /presentation\.code/);
  assert.match(errorNotice, /presentation\.recovery/);
  assert.match(errorNotice, /presentation\.retryable/);
  for (const code of [
    "REPOSITORY_STATE_STALE",
    "REPOSITORY_WORKTREE_OCCUPIED",
    "REPOSITORY_CONFLICT",
    "REPOSITORY_AUTHENTICATION_FAILED",
    "REPOSITORY_NON_FAST_FORWARD",
    "REPOSITORY_OUTPUT_LIMIT",
    "RUNTIME_FILES_PATH_INACCESSIBLE",
    "RUNTIME_FILES_BASE_INACCESSIBLE",
    "RUNTIME_FILES_FILE_NOT_FOUND",
    "RUNTIME_FILES_OPERATION_FAILED",
    "RUNTIME_PATH_REQUIRED",
    "RUNTIME_PATH_TOO_LONG",
    "RUNTIME_PATH_INVALID",
    "RUNTIME_PATH_NOT_FOUND",
    "RUNTIME_PATH_INACCESSIBLE",
    "RUNTIME_PATH_SCOPE_DENIED",
  ]) assert.match(errorPresentation, new RegExp(code));
  assert.match(errorPresentation, /error instanceof ApiError/);
  assert.match(apiClient, /payload\.error\?\.retryable/);
});

test("Repository navigation keeps portal, breadcrumb path, and confirmation contracts", async () => {
  const [environment, workspace, worktrees, popoverContent, dialogContent, repositoryApi] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue"),
    source("components/ui/popover/PopoverContent.vue"),
    source("components/ui/dialog/DialogContent.vue"),
    source("api/repository.ts"),
  ]);

  assert.match(popoverContent, /PopoverPortal/);
  assert.match(dialogContent, /DialogPortal/);
  assert.doesNotMatch(environment, /@open-auto-focus\.prevent/);
  assert.match(workspace, /<template #separator[\s\S]*<template #trigger>[\s\S]*<button/);
  assert.match(await source("apps/control-plane/file-manager/FileManagerNavigation.vue"), /class="repository-workspace-path-segment"/);
  assert.match(workspace, /const breadcrumbSegments = computed/);
  assert.match(workspace, /tabindex="-1"/);
  assert.doesNotMatch(workspace, /role="tablist"|navigateOpenTabs|repository-workspace-tab-close/);

  assert.match(repositoryApi, /new URLSearchParams/);
  assert.match(repositoryApi, /encodeURIComponent\(target\.sessionId\)/);
  assert.doesNotMatch(repositoryApi, /\?path=\$\{/);
  assert.match(workspace, /const id = `file:\$\{entry\.path\}`/);
  assert.doesNotMatch(workspace, /const id = `diff:|getRepositoryDiff/);
  assert.match(workspace, /tabs\.value\.push\(\{ \.\.\.file, id, kind: "file" \}\)/);
  assert.match(workspace, /<RepositoryFilePreview :content="activeTab\.content"/);

  assert.match(worktrees, /workspaceSelection:[\s\S]*repositoryContextId:[\s\S]*worktreeId:/);
  assert.match(worktrees, /<NewWorktreeDialog/);
  assert.match(workspace, /confirm: true/);
  assert.doesNotMatch(workspace, /data-discard-cancel|This commits the current index only/);
});

test("Worktree moves into the main worktree are capability-gated, preflighted, and confirmed", async () => {
  const [panel, tab, pane, repositoryApi, presentation, apiError] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorktreesTab.vue"),
    source("apps/control-plane/instance-detail/SessionPaneContent.vue"),
    source("api/repository.ts"),
    source("apps/control-plane/instance-detail/repositoryErrorPresentation.ts"),
    source("i18n/apiError.ts"),
  ]);

  assert.match(panel, /v-if="canManageWorktrees && moveToMainSupported"/);
  assert.match(panel, /:disabled="worktree\.isMain \|\| Boolean\(preparingMoveToMainId\)"/);
  assert.match(panel, /repository\.worktreesPanel\.blockers\.mainDirty/);
  assert.match(panel, /"main-session-occupied": "repository\.worktreesPanel\.blockers\.mainSessionOccupied"/);
  assert.match(panel, /getRepositoryWorkspaceWorktreeMovePreflight/);
  assert.match(panel, /moveRepositoryWorkspaceWorktreeToMain/);
  assert.match(panel, /:disabled="movingWorktree \|\| !movePreflight\?\.canMove"/);
  assert.match(panel, /expectedSnapshotId: worktrees\.value\.snapshotId/);
  assert.match(panel, /queryClient\.invalidateQueries\(\{ queryKey: \["repository-context"/);
  assert.doesNotMatch(panel, /--force|discard/i);
  assert.match(tab, /:move-to-main-supported="moveToMainSupported"/);
  assert.match(pane, /supportsRepositoryWorktreeMoveToMain\(instance\.capabilities\)/);
  assert.match(repositoryApi, /controlPlaneRepository\.moveWorktreeToMainPreflight\(target, input\)/);
  assert.match(repositoryApi, /controlPlaneRepository\.moveWorktreeToMain\(target, input\)/);
  assert.match(presentation, /"REPOSITORY_MAIN_DIRTY", "REPOSITORY_MOVE_CONFLICT"/);
  assert.match(apiError, /REPOSITORY_MAIN_DIRTY: \{ key: "errors\.REPOSITORY_MAIN_DIRTY" \}/);
  assert.match(apiError, /REPOSITORY_MOVE_CONFLICT: \{ key: "errors\.REPOSITORY_MOVE_CONFLICT" \}/);
});

test("Repository file manager stays usable without a Git worktree", async () => {
  const [workspace, environment, workspaceTab, locales] = await Promise.all([
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("apps/control-plane/instance-detail/RepositoryEnvironment.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspaceTab.vue"),
    source("i18n/locales/zh-CN/repository.ts"),
  ]);

  // Browsing and file mutations only need the server-resolved workspace root.
  assert.match(workspace, /const gitBacked = computed\(\(\) => props\.context\.availability === "available"\s*&& Boolean\(props\.context\.repositoryRoot\)\s*&& runtimePathWithin\(props\.context\.repositoryRoot!, currentDirectoryPath\.value\)\)/);
  assert.match(workspace, /if \(gitBacked\.value\) void refreshRepositoryState\(\)/);
  assert.match(workspace, /<DropdownMenuItem v-if="gitBacked" @select="openChangesReview">/);
  assert.match(workspace, /expectedSnapshotId: listing\.snapshotId/);
  assert.match(workspaceTab, /<RepositoryWorkspace[\s\S]*:context="contextQuery\.data\.value"/);

  assert.match(environment, /const workspaceBrowsable = computed\(\(\) => Boolean\(context\.value\?\.repositoryRoot\)\)/);
  assert.match(environment, /class="repository-environment-row repository-environment-files"[\s\S]{0,120}:disabled="!workspaceBrowsable"[\s\S]{0,400}openRepositoryWorkspace\('files'\)/);
  assert.match(environment, /<small v-else-if="workspaceBrowsable">\{\{ unavailableMessage \}\}<\/small>/);
  assert.match(environment, /repository-environment-review"[\s\S]{0,200}:disabled="context\.availability !== 'available'"/);
  assert.match(locales, /REPOSITORY_NOT_WORKTREE: "该操作需要 Git 工作树。/);
});

test("Repository file manager exposes runtime drives only when advertised", async () => {
  const [pane, tab, workspace, uiApi] = await Promise.all([
    source("apps/control-plane/instance-detail/SessionPaneContent.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspaceTab.vue"),
    source("apps/control-plane/instance-detail/RepositoryWorkspace.vue"),
    source("api/repository.ts"),
  ]);
  assert.match(pane, /:runtime-file-drives-supported="supportsControlledInstanceRuntimeFileDrives\(instance\.capabilities\)"/);
  assert.match(tab, /:runtime-file-drives-supported="runtimeFileDrivesSupported"/);
  assert.match(workspace, /<DropdownMenu v-if="showDriveSwitcher">/);
  assert.match(workspace, /v-for="drive in drives"/);
  assert.match(workspace, /@select="switchDrive\(drive\)"/);
  assert.match(workspace, /getRuntimeFileDrives\(target\.value\)/);
  assert.match(workspace, /repository\.fileManager\.switchToDrive/);
  assert.match(uiApi, /export function getRuntimeFileDrives/);
  assert.match(uiApi, /runtimeFileBasePath\(target\)\}\/drives/);
});
