const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");
const { createGitFixture, git } = require("./fixtures/git-repository.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, allowSyntheticDefaultImports: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { RepositorySessionResolver, repositoryWorktreeId } = require("../packages/controlled-instance/src/repository/context.ts");
const { RepositoryOperationError } = require("../packages/controlled-instance/src/repository/changes.ts");
const { registerRepositoryRoutes } = require("../packages/controlled-instance/src/repository/routes.ts");
const { ManagedWorktreeRegistry, RepositoryWorktreeService } = require("../packages/controlled-instance/src/repository/worktrees.ts");

function setup(fixture, options = {}) {
  const aiSessions = options.aiSessions || [{ id: "ai-current", cwd: fixture.root, status: "running" }];
  const appSessions = options.appSessions || [];
  const resolver = new RepositorySessionResolver({
    aiSession: (id) => aiSessions.find((session) => session.id === id),
    appSession: (id) => appSessions.find((session) => session.id === id),
  });
  const resolve = () => resolver.resolveAiSession("ai-current");
  const managedRoot = options.managedRoot || path.join(fixture.base, "managed-worktrees");
  const registry = new ManagedWorktreeRegistry(managedRoot);
  const service = new RepositoryWorktreeService(
    resolve,
    registry,
    { aiSessions: () => aiSessions, appSessions: () => appSessions },
    options.workspaceRoots || [fixture.base],
    undefined,
    options.gitOptions,
  );
  return { aiSessions, appSessions, resolve, managedRoot, registry, service };
}

function managedPath(registryRoot, worktreeId) {
  const data = JSON.parse(fs.readFileSync(path.join(registryRoot, "registry.json"), "utf8"));
  return data.entries.find((entry) => entry.worktreeId === worktreeId)?.path;
}

function worktreeStatus(worktreePath) {
  return Object.fromEntries(git(worktreePath, ["status", "--porcelain=v2", "--untracked-files=all"]).split("\n").filter(Boolean).map((line) => {
    const fields = line.split(" ");
    return fields[0] === "?" ? [fields.slice(1).join(" "), "??"] : [fields.slice(8).join(" "), fields[1]];
  }));
}

function moveSetup(fixture, options = {}) {
  // The default fixture keeps a running session in the main worktree, and an occupied
  // main worktree refuses moves. Move tests resolve the repository from a finished session.
  return setup(fixture, { ...options, aiSessions: options.aiSessions || [{ id: "ai-current", cwd: fixture.root, status: "failed" }] });
}

test("managed worktree registry does not create storage until a mutation needs it", () => {
  const fixture = createGitFixture();
  const managedRoot = path.join(fixture.base, "not-created-yet", "managed-worktrees");
  new ManagedWorktreeRegistry(managedRoot);
  assert.equal(fs.existsSync(managedRoot), false);
});

test("worktree listing returns opaque ids, state, authorization, and session occupancy", async () => {
  const fixture = createGitFixture();
  const externalPath = fixture.createWorktree("external");
  const detachedPath = fixture.createWorktree("detached");
  git(detachedPath, ["checkout", "--detach"]);
  fixture.lockWorktree(externalPath, "do not move");
  const prunablePath = fixture.createWorktree("prunable");
  fixture.makeWorktreePrunable(prunablePath);
  const appSessions = [{ id: "app-external", workspace: { cwd: detachedPath }, status: "running" }];
  const { resolve, service } = setup(fixture, { workspaceRoots: [path.dirname(externalPath)], appSessions });
  const context = await resolve();
  const listed = await service.list();
  assert.equal(JSON.stringify(listed).includes(fixture.base), false);
  assert.equal(listed.items.find((item) => item.isCurrent).id, context.context.currentWorktree.id);
  assert.deepEqual(listed.items.find((item) => item.isCurrent).activeAiSessionIds, ["ai-current"]);
  const external = listed.items.find((item) => item.head.branch === "fixture/external");
  assert.equal(external.managed, false);
  assert.equal(external.locked, true);
  assert.equal(external.lockReason, "do not move");
  assert.equal(external.canCreateAiSession, false);
  assert.equal(listed.items.some((item) => item.head.state === "detached"), true);
  assert.deepEqual(listed.items.find((item) => item.head.state === "detached").activeAppSessionIds, ["app-external"]);
  assert.equal(listed.items.some((item) => item.prunable), true);
});

test("external worktrees can host sessions only inside configured workspace roots", async () => {
  const fixture = createGitFixture();
  const externalPath = fixture.createWorktree("external-auth");
  const allowed = setup(fixture, { workspaceRoots: [path.dirname(externalPath)] });
  const allowedList = await allowed.service.list();
  const target = allowedList.items.find((item) => item.head.branch === "fixture/external-auth");
  assert.equal(target.managed, false);
  assert.equal(target.canCreateAiSession, true);
  assert.equal(await allowed.service.resolveWorkspace(allowedList.repositoryContextId, target.id), fs.realpathSync(externalPath));

  const denied = setup(fixture, { workspaceRoots: [path.join(fixture.base, "unrelated")] });
  fs.mkdirSync(path.join(fixture.base, "unrelated"), { recursive: true });
  const deniedList = await denied.service.list();
  const deniedTarget = deniedList.items.find((item) => item.head.branch === "fixture/external-auth");
  assert.equal(deniedTarget.canCreateAiSession, false);
  assert.equal(deniedTarget.createAiSessionBlockers.includes("outside-workspace-roots"), true);
  await assert.rejects(() => denied.service.resolveWorkspace(deniedList.repositoryContextId, deniedTarget.id), (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE");
});

test("existing sessions do not block another AI session and host app sessions are not double-counted", async () => {
  const fixture = createGitFixture();
  const aiSessions = [
    { id: "ai-current", appSessionId: "app-current", cwd: fixture.root, status: "running" },
    { id: "ai-second", appSessionId: "app-second", cwd: fixture.root, status: "idle" },
  ];
  const appSessions = [
    { id: "app-current", workspace: { cwd: fixture.root }, status: "running" },
    { id: "app-second", workspace: { cwd: fixture.root }, status: "running" },
    { id: "app-closed", workspace: { cwd: fixture.root }, status: "closed" },
  ];
  const { service } = setup(fixture, { aiSessions, appSessions });
  const current = (await service.list()).items.find((item) => item.isCurrent);
  assert.deepEqual(current.activeAiSessionIds, ["ai-current", "ai-second"]);
  assert.deepEqual(current.activeAppSessionIds, []);
  assert.equal(current.canCreateAiSession, true);
  assert.equal(current.createAiSessionBlockers.includes("session-occupied"), false);
  assert.equal(current.removeBlockers.includes("session-occupied"), true);
});

test("an active session with a missing nested cwd still blocks worktree removal", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const state = await setupResult.resolve();
  const created = await setupResult.service.create({
    mode: "new-branch",
    branchName: "feature/missing-session-cwd",
    startRef: "HEAD",
    expectedSnapshotId: state.context.snapshotId,
  });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);
  setupResult.aiSessions.push({ id: "ai-missing-cwd", cwd: path.join(targetPath, "deleted-subdirectory"), status: "running" });
  const target = (await setupResult.service.list()).items.find((item) => item.id === created.worktreeId);
  assert.deepEqual(target.activeAiSessionIds, ["ai-missing-cwd"]);
  assert.equal(target.removeBlockers.includes("session-occupied"), true);
});

test("worktree moves are only blocked by running sessions rooted in the main worktree", async () => {
  const fixture = createGitFixture();
  const elsewhere = path.join(fixture.base, "elsewhere");
  fs.mkdirSync(elsewhere, { recursive: true });
  const setupResult = setup(fixture, {
    aiSessions: [{ id: "ai-current", cwd: fixture.root, status: "idle" }],
    appSessions: [
      { id: "app-main-stopped", workspace: { cwd: fixture.root }, status: "stopped" },
      { id: "app-elsewhere", workspace: { cwd: elsewhere }, status: "running" },
    ],
  });
  const state = await setupResult.resolve();
  const created = await setupResult.service.create({
    mode: "new-branch",
    branchName: "feature/idle-main",
    startRef: "HEAD",
    expectedSnapshotId: state.context.snapshotId,
  });
  const preflight = () => setupResult.service.moveToMainPreflight({ worktreeId: created.worktreeId });

  // A session between turns still occupies the worktree for removal, but does not block a move.
  const idleMain = (await setupResult.service.list()).items.find((item) => item.isCurrent);
  assert.deepEqual(idleMain.activeAiSessionIds, ["ai-current"]);
  assert.equal(idleMain.removeBlockers.includes("session-occupied"), true);
  assert.equal((await preflight()).canMove, true);

  // A running session outside the main worktree is not associated with it.
  setupResult.aiSessions.push({ id: "ai-elsewhere", cwd: elsewhere, status: "running" });
  assert.equal((await preflight()).canMove, true);

  // A running session rooted in the main worktree refuses the move.
  setupResult.appSessions.push({ id: "app-main-running", workspace: { cwd: fixture.root }, status: "running" });
  const occupied = await preflight();
  assert.equal(occupied.canMove, false);
  assert.deepEqual(occupied.blockers, ["main-session-occupied"]);

  // A turn parked on an approval (`waiting`) is still running.
  setupResult.appSessions.pop();
  setupResult.aiSessions[0].status = "waiting";
  const waiting = await preflight();
  assert.equal(waiting.canMove, false);
  assert.deepEqual(waiting.blockers, ["main-session-occupied"]);

  setupResult.aiSessions[0].status = "failed";
  assert.equal((await preflight()).canMove, true);
});

test("worktree listing fails closed when Git cannot determine dirty state", async () => {
  const fixture = createGitFixture();
  const gitWrapper = path.join(fixture.base, "git-status-failure.js");
  fs.writeFileSync(gitWrapper, `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const subcommand = args.find((arg) => !arg.startsWith("-") && arg !== "color.ui=false" && arg !== "core.pager=cat" && arg !== "pager.branch=false" && arg !== "diff.external=" && arg !== "diff.trustExitCode=false" && arg !== "diff.colorMoved=false");
if (subcommand === "status") process.exit(71);
const result = spawnSync("git", args, { stdio: "inherit" });
process.exit(result.status ?? 1);
`);
  fs.chmodSync(gitWrapper, 0o700);
  const { service } = setup(fixture, { gitOptions: { gitCommand: gitWrapper } });

  await assert.rejects(() => service.list(), (error) => error?.code === "GIT_EXIT");
});

test("managed worktrees are allocated privately from new and existing branches", async () => {
  const fixture = createGitFixture();
  const { aiSessions, appSessions, resolve, managedRoot, service } = setup(fixture);
  const before = await resolve();
  const created = await service.create({ mode: "new-branch", branchName: "feature/managed", startRef: "HEAD", expectedSnapshotId: before.context.snapshotId });
  const createdItem = created.worktrees.items.find((item) => item.id === created.worktreeId);
  assert.equal(createdItem.managed, true);
  assert.equal(createdItem.canCreateAiSession, true);
  assert.equal(JSON.stringify(created).includes(managedRoot), false);
  const createdPath = managedPath(managedRoot, created.worktreeId);
  assert.equal(createdPath.startsWith(`${fs.realpathSync(managedRoot)}${path.sep}`), true);
  assert.equal(git(createdPath, ["branch", "--show-current"]), "feature/managed");

  fixture.git(["branch", "feature/existing"]);
  const next = await resolve();
  const existing = await service.create({ mode: "existing-branch", branchName: "feature/existing", expectedSnapshotId: next.context.snapshotId });
  assert.equal(git(managedPath(managedRoot, existing.worktreeId), ["branch", "--show-current"]), "feature/existing");
  const reloaded = new ManagedWorktreeRegistry(managedRoot);
  const reloadedService = new RepositoryWorktreeService(
    resolve,
    reloaded,
    { aiSessions: () => aiSessions, appSessions: () => appSessions },
    [fixture.base],
  );
  assert.equal((await reloadedService.list()).items.find((item) => item.id === existing.worktreeId).managed, true);
});

test("registry reconciliation recovers interrupted creation only when Git state matches the recorded intent", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const state = await setupResult.resolve();
  const destination = setupResult.registry.allocate(state.context.repositoryId, "HEAD", "interrupted-create");
  const worktreeId = repositoryWorktreeId(state.context.repositoryId, path.resolve(destination));
  const oid = fixture.git(["rev-parse", "HEAD"]);
  setupResult.registry.prepare(state.context.repositoryId, worktreeId, destination, {
    requestId: "interrupted-create",
    ref: { type: "head" },
    resolvedOid: oid,
    checkout: "detached",
  });
  fixture.git(["worktree", "add", "--detach", destination, oid]);

  const recoveredSetup = setup(fixture, { managedRoot: setupResult.managedRoot });
  const recovered = (await recoveredSetup.service.list()).items.find((item) => item.id === worktreeId);
  assert.equal(recovered.managed, true);
  const registry = JSON.parse(fs.readFileSync(path.join(setupResult.managedRoot, "registry.json"), "utf8"));
  assert.equal(registry.version, 2);
  assert.equal(registry.entries.find((entry) => entry.worktreeId === worktreeId).state, "ready");
});

test("v0.0.21 registry downgrade preserves the existing worktree generation on re-upgrade", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const state = await setupResult.resolve();
  const created = await setupResult.service.create({
    mode: "new-branch",
    branchName: "feature/downgrade-roundtrip",
    startRef: "HEAD",
    expectedSnapshotId: state.context.snapshotId,
  });
  const registryPath = path.join(setupResult.managedRoot, "registry.json");
  const current = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  fs.writeFileSync(registryPath, `${JSON.stringify({
    version: 1,
    entries: current.entries.map(({ repositoryId, worktreeId, path: worktreePath, createdAt }) => ({
      repositoryId,
      worktreeId,
      path: worktreePath,
      createdAt,
    })),
  }, null, 2)}\n`);

  const upgraded = setup(fixture, { managedRoot: setupResult.managedRoot });
  const target = (await upgraded.service.list()).items.find((item) => item.id === created.worktreeId);
  assert.equal(target.managed, true);
  assert.equal(JSON.parse(fs.readFileSync(registryPath, "utf8")).version, 2);
});

test("stale registry ownership does not transfer to a replacement external worktree and external worktrees remain removable", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const state = await setupResult.resolve();
  const created = await setupResult.service.create({
    mode: "new-branch",
    branchName: "feature/original-generation",
    startRef: "HEAD",
    expectedSnapshotId: state.context.snapshotId,
  });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);
  fixture.git(["worktree", "remove", targetPath]);
  fixture.git(["branch", "feature/replacement-generation"]);
  fixture.git(["worktree", "add", targetPath, "feature/replacement-generation"]);

  const replacementSetup = setup(fixture, { managedRoot: setupResult.managedRoot });
  const replacementList = await replacementSetup.service.list();
  const replacement = replacementList.items.find((item) => item.id === created.worktreeId);
  assert.equal(replacement.managed, false);
  assert.equal(replacement.canRemove, true);
  assert.equal(replacement.removeBlockers.includes("external-worktree"), false);
  await replacementSetup.service.remove({ worktreeId: replacement.id, expectedSnapshotId: replacementList.snapshotId, confirm: true });
  assert.equal(fs.existsSync(targetPath), false);
});

test("interrupted removal rolls back to ready when the original generation still exists", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const state = await setupResult.resolve();
  const created = await setupResult.service.create({
    mode: "new-branch",
    branchName: "feature/interrupted-remove",
    startRef: "HEAD",
    expectedSnapshotId: state.context.snapshotId,
  });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);
  setupResult.registry.beginRemove(created.worktreeId, targetPath);

  const recoveredSetup = setup(fixture, { managedRoot: setupResult.managedRoot });
  const recovered = (await recoveredSetup.service.list()).items.find((item) => item.id === created.worktreeId);
  assert.equal(recovered.managed, true);
  assert.equal(recovered.canRemove, true);
});

test("AI session worktrees are idempotent per request and detach occupied refs", async () => {
  const fixture = createGitFixture();
  fixture.git(["branch", "feature/free"]);
  const { managedRoot, service } = setup(fixture);

  const current = await service.createForAiSession({ ref: { type: "branch", name: "main" }, clientRequestId: "session-main" });
  const currentPath = managedPath(managedRoot, current.worktreeId);
  assert.equal(git(currentPath, ["branch", "--show-current"]), "");
  assert.equal(git(currentPath, ["rev-parse", "HEAD"]), fixture.git(["rev-parse", "main"]));

  const repeated = await service.createForAiSession({ ref: { type: "branch", name: "main" }, clientRequestId: "session-main" });
  assert.equal(repeated.worktreeId, current.worktreeId);

  const head = await service.createForAiSession({ ref: { type: "head" }, clientRequestId: "session-head" });
  assert.notEqual(head.worktreeId, current.worktreeId);
  assert.equal(git(managedPath(managedRoot, head.worktreeId), ["branch", "--show-current"]), "");

  const free = await service.createForAiSession({ ref: { type: "branch", name: "feature/free" }, clientRequestId: "session-free" });
  assert.equal(git(managedPath(managedRoot, free.worktreeId), ["branch", "--show-current"]), "feature/free");
  const occupied = await service.createForAiSession({ ref: { type: "branch", name: "feature/free" }, clientRequestId: "session-free-second" });
  assert.equal(git(managedPath(managedRoot, occupied.worktreeId), ["branch", "--show-current"]), "");
  assert.equal(git(managedPath(managedRoot, occupied.worktreeId), ["rev-parse", "HEAD"]), fixture.git(["rev-parse", "feature/free"]));
});

test("AI session worktree creation never removes a preexisting unregistered destination", async () => {
  const fixture = createGitFixture();
  const { managedRoot, registry, resolve, service } = setup(fixture);
  const state = await resolve();
  const destination = registry.allocate(state.context.repositoryId, "HEAD", "preexisting-request");
  fs.mkdirSync(destination, { recursive: true });
  const marker = path.join(destination, "keep.txt");
  fs.writeFileSync(marker, "owned by somebody else\n");

  await assert.rejects(
    () => service.createForAiSession({ ref: { type: "head" }, clientRequestId: "preexisting-request" }),
    (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE",
  );
  assert.equal(fs.readFileSync(marker, "utf8"), "owned by somebody else\n");
  assert.equal(fs.existsSync(path.join(managedRoot, "registry.json")), false);
});

test("worktree creation serializes refs, rejects stale snapshots, and detaches occupied branches", async () => {
  const fixture = createGitFixture();
  fixture.git(["branch", "feature/free"]);
  const { resolve, managedRoot, service } = setup(fixture);
  const state = await resolve();
  const attempts = await Promise.allSettled([
    service.create({ mode: "new-branch", branchName: "feature/race", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId }),
    service.create({ mode: "new-branch", branchName: "feature/race", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId }),
  ]);
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(attempts.filter((result) => result.status === "rejected").length, 1);

  const fresh = await resolve();
  await assert.rejects(() => service.create({ mode: "existing-branch", branchName: "feature/free", expectedSnapshotId: `${fresh.context.snapshotId}-stale` }), (error) => error instanceof RepositoryOperationError && error.code === "REPOSITORY_STATE_STALE");

  const free = await service.create({ mode: "existing-branch", branchName: "feature/free", expectedSnapshotId: fresh.context.snapshotId });
  assert.equal(git(managedPath(managedRoot, free.worktreeId), ["branch", "--show-current"]), "feature/free");

  const occupied = await service.create({ mode: "existing-branch", branchName: "main", expectedSnapshotId: fresh.context.snapshotId });
  const occupiedPath = managedPath(managedRoot, occupied.worktreeId);
  assert.equal(git(occupiedPath, ["branch", "--show-current"]), "");
  assert.equal(git(occupiedPath, ["rev-parse", "HEAD"]), fixture.git(["rev-parse", "main"]));
  assert.equal(occupied.worktrees.items.find((item) => item.id === occupied.worktreeId).head.state, "detached");

  await assert.rejects(() => service.create({ mode: "new-branch", branchName: "feature/free", startRef: "HEAD", expectedSnapshotId: fresh.context.snapshotId }), (error) => error instanceof RepositoryOperationError && error.code === "REPOSITORY_BRANCH_OCCUPIED");
  await assert.rejects(() => service.create({ mode: "existing-branch", branchName: "feature/missing", expectedSnapshotId: fresh.context.snapshotId }), (error) => error instanceof RepositoryOperationError && error.code === "REPOSITORY_BRANCH_INVALID");
});

test("managed worktree removal is non-force, retains branches, and honors safety blockers", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const before = await setupResult.resolve();
  const created = await setupResult.service.create({ mode: "new-branch", branchName: "feature/remove", startRef: "HEAD", expectedSnapshotId: before.context.snapshotId });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);
  fixture.write("main-dirty.txt", "main only\n");
  fs.writeFileSync(path.join(targetPath, "dirty.txt"), "dirty\n");
  const dirtyList = await setupResult.service.list();
  await assert.rejects(() => setupResult.service.remove({ worktreeId: created.worktreeId, expectedSnapshotId: dirtyList.snapshotId, confirm: true }), (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE");
  fs.unlinkSync(path.join(targetPath, "dirty.txt"));

  setupResult.aiSessions.push({ id: "ai-occupied", cwd: targetPath, status: "running" });
  const occupied = await setupResult.service.list();
  await assert.rejects(() => setupResult.service.remove({ worktreeId: created.worktreeId, expectedSnapshotId: occupied.snapshotId, confirm: true }), (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE");
  setupResult.aiSessions.pop();

  const removable = await setupResult.service.list();
  const removed = await setupResult.service.remove({ worktreeId: created.worktreeId, expectedSnapshotId: removable.snapshotId, confirm: true });
  assert.equal(removed.branchRetained, true);
  assert.equal(fs.existsSync(targetPath), false);
  assert.equal(fixture.git(["show-ref", "--verify", "refs/heads/feature/remove"]).length > 0, true);
  const main = removed.worktrees.items.find((item) => item.isMain);
  await assert.rejects(() => setupResult.service.remove({ worktreeId: main.id, expectedSnapshotId: removed.worktrees.snapshotId, confirm: true }), (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE");
});

test("worktree removal rejects locked, prunable, stale, and current worktrees", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const currentList = await setupResult.service.list();
  const current = currentList.items.find((item) => item.isCurrent);
  await assert.rejects(() => setupResult.service.remove({ worktreeId: current.id, expectedSnapshotId: currentList.snapshotId, confirm: true }), (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE");

  let state = await setupResult.resolve();
  const locked = await setupResult.service.create({ mode: "new-branch", branchName: "feature/locked", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId });
  const lockedPath = managedPath(setupResult.managedRoot, locked.worktreeId);
  fixture.lockWorktree(lockedPath, "fixture managed lock");
  const lockedList = await setupResult.service.list();
  await assert.rejects(() => setupResult.service.remove({ worktreeId: locked.worktreeId, expectedSnapshotId: lockedList.snapshotId, confirm: true }), (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE");

  state = await setupResult.resolve();
  const prunable = await setupResult.service.create({ mode: "new-branch", branchName: "feature/prunable", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId });
  fixture.makeWorktreePrunable(managedPath(setupResult.managedRoot, prunable.worktreeId));
  const prunableList = await setupResult.service.list();
  assert.equal(prunableList.items.find((item) => item.id === prunable.worktreeId).prunable, true);
  assert.equal(prunableList.items.find((item) => item.id === prunable.worktreeId).managed, true);
  await assert.rejects(() => setupResult.service.remove({ worktreeId: prunable.worktreeId, expectedSnapshotId: prunableList.snapshotId, confirm: true }), (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE");

  state = await setupResult.resolve();
  const stale = await setupResult.service.create({ mode: "new-branch", branchName: "feature/stale-remove", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId });
  const beforeDirty = await setupResult.service.list();
  fs.writeFileSync(path.join(managedPath(setupResult.managedRoot, stale.worktreeId), "late.txt"), "late\n");
  await assert.rejects(() => setupResult.service.remove({ worktreeId: stale.worktreeId, expectedSnapshotId: beforeDirty.snapshotId, confirm: true }), (error) => error.code === "REPOSITORY_STATE_STALE");
});

test("moving a worktree into the main worktree carries staged, unstaged, deleted, and untracked changes", async () => {
  const fixture = createGitFixture();
  fixture.write("removed.txt", "removed\n");
  fixture.commit("add removable file");
  const setupResult = moveSetup(fixture);
  const before = await setupResult.resolve();
  const created = await setupResult.service.create({ mode: "new-branch", branchName: "feature/move", startRef: "HEAD", expectedSnapshotId: before.context.snapshotId });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);

  fixture.write("shared.txt", "main only\n");
  fixture.commit("main keeps its own commit");
  fs.writeFileSync(path.join(targetPath, "staged.txt"), "staged\n");
  git(targetPath, ["add", "staged.txt"]);
  fs.writeFileSync(path.join(targetPath, "tracked.txt"), "worktree change\n");
  fs.unlinkSync(path.join(targetPath, "removed.txt"));
  fs.writeFileSync(path.join(targetPath, "untracked.txt"), "untracked\n");
  const carriedStatus = worktreeStatus(targetPath);
  assert.deepEqual(carriedStatus, { "staged.txt": "A.", "tracked.txt": ".M", "removed.txt": ".D", "untracked.txt": "??" });

  const listed = await setupResult.service.list();
  const target = listed.items.find((item) => item.id === created.worktreeId);
  assert.equal(target.canRemove, false);
  assert.deepEqual(target.removeBlockers, ["dirty"]);
  const preflight = await setupResult.service.moveToMainPreflight({ worktreeId: created.worktreeId });
  assert.equal(preflight.canMove, true);
  assert.deepEqual(preflight.blockers, []);
  assert.equal(preflight.targetBranch, "feature/move");
  assert.deepEqual(preflight.targetChanges, { conflicts: 0, staged: 1, unstaged: 2, untracked: 1 });
  assert.equal(preflight.mainWorktreeId, listed.items.find((item) => item.isMain).id);
  assert.equal(preflight.mainBranch, "main");

  const moved = await setupResult.service.moveToMain({ worktreeId: created.worktreeId, expectedSnapshotId: listed.snapshotId, confirm: true });
  assert.equal(moved.movedWorktreeId, created.worktreeId);
  assert.equal(moved.adoptedBranch, "feature/move");
  assert.equal(moved.carriedChanges, true);
  assert.equal(moved.previousHead, target.head.oid);
  assert.equal(fs.existsSync(targetPath), false);
  assert.equal(fixture.git(["branch", "--show-current"]), "feature/move");
  assert.deepEqual(worktreeStatus(fixture.root), carriedStatus);
  assert.equal(fixture.git(["stash", "list"]), "");
  assert.equal(fs.readFileSync(path.join(fixture.root, "staged.txt"), "utf8"), "staged\n");
  assert.equal(fs.readFileSync(path.join(fixture.root, "untracked.txt"), "utf8"), "untracked\n");
  assert.equal(fs.existsSync(path.join(fixture.root, "removed.txt")), false);
  assert.equal(fixture.git(["show-ref", "--verify", "refs/heads/feature/move"]).length > 0, true);
  assert.equal(moved.worktrees.items.some((item) => item.id === created.worktreeId), false);
  assert.equal(worktreeStatus(fixture.root)["shared.txt"], undefined);
});

test("moving a worktree into a dirty main worktree is refused by preflight and by the mutation", async () => {
  const fixture = createGitFixture();
  const setupResult = moveSetup(fixture);
  const before = await setupResult.resolve();
  const created = await setupResult.service.create({ mode: "new-branch", branchName: "feature/dirty-main", startRef: "HEAD", expectedSnapshotId: before.context.snapshotId });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);
  fs.writeFileSync(path.join(targetPath, "work.txt"), "work\n");

  const clean = await setupResult.service.moveToMainPreflight({ worktreeId: created.worktreeId });
  assert.equal(clean.canMove, true);

  fixture.write("main-only.txt", "uncommitted\n");
  const dirty = await setupResult.service.moveToMainPreflight({ worktreeId: created.worktreeId });
  assert.equal(dirty.canMove, false);
  assert.deepEqual(dirty.blockers, ["main-dirty"]);
  const listed = await setupResult.service.list();
  await assert.rejects(
    () => setupResult.service.moveToMain({ worktreeId: created.worktreeId, expectedSnapshotId: listed.snapshotId, confirm: true }),
    (error) => error.code === "REPOSITORY_MAIN_DIRTY",
  );
  assert.equal(fixture.git(["branch", "--show-current"]), "main");
  assert.equal(fixture.git(["status", "--porcelain=v2"]).includes("main-only.txt"), true);
  assert.equal(fs.existsSync(targetPath), true);
  assert.equal(fs.existsSync(path.join(targetPath, "work.txt")), true);
});

test("moving a clean worktree keeps the branch, removes the directory, and reports no carried changes", async () => {
  const fixture = createGitFixture();
  const setupResult = moveSetup(fixture);
  const before = await setupResult.resolve();
  const created = await setupResult.service.create({ mode: "new-branch", branchName: "feature/clean-move", startRef: "HEAD", expectedSnapshotId: before.context.snapshotId });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);
  const listed = await setupResult.service.list();
  const moved = await setupResult.service.moveToMain({ worktreeId: created.worktreeId, expectedSnapshotId: listed.snapshotId, confirm: true });
  assert.equal(moved.carriedChanges, false);
  assert.equal(fs.existsSync(targetPath), false);
  assert.equal(fixture.git(["branch", "--show-current"]), "feature/clean-move");
  assert.equal(fixture.git(["stash", "list"]), "");
  assert.deepEqual(worktreeStatus(fixture.root), {});
});

test("worktree moves reject detached heads, occupied worktrees, stale snapshots, and the main worktree", async () => {
  const fixture = createGitFixture();
  const setupResult = moveSetup(fixture);
  let state = await setupResult.resolve();

  const detached = await setupResult.service.create({ mode: "new-branch", branchName: "feature/move-detached", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId });
  const detachedPath = managedPath(setupResult.managedRoot, detached.worktreeId);
  git(detachedPath, ["checkout", "--detach"]);
  const detachedPreflight = await setupResult.service.moveToMainPreflight({ worktreeId: detached.worktreeId });
  assert.equal(detachedPreflight.canMove, false);
  assert.deepEqual(detachedPreflight.blockers, ["detached-head"]);
  const detachedList = await setupResult.service.list();
  await assert.rejects(
    () => setupResult.service.moveToMain({ worktreeId: detached.worktreeId, expectedSnapshotId: detachedList.snapshotId, confirm: true }),
    (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE",
  );

  state = await setupResult.resolve();
  const occupied = await setupResult.service.create({ mode: "new-branch", branchName: "feature/move-occupied", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId });
  const occupiedPath = managedPath(setupResult.managedRoot, occupied.worktreeId);
  setupResult.aiSessions.push({ id: "ai-occupied", cwd: occupiedPath, status: "running" });
  const occupiedPreflight = await setupResult.service.moveToMainPreflight({ worktreeId: occupied.worktreeId });
  assert.deepEqual(occupiedPreflight.blockers, ["session-occupied"]);
  assert.equal(occupiedPreflight.canMove, false);
  const occupiedList = await setupResult.service.list();
  await assert.rejects(
    () => setupResult.service.moveToMain({ worktreeId: occupied.worktreeId, expectedSnapshotId: occupiedList.snapshotId, confirm: true }),
    (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE",
  );
  setupResult.aiSessions.pop();

  const staleList = await setupResult.service.list();
  fs.writeFileSync(path.join(detachedPath, "late.txt"), "late\n");
  await assert.rejects(
    () => setupResult.service.moveToMain({ worktreeId: occupied.worktreeId, expectedSnapshotId: staleList.snapshotId, confirm: true }),
    (error) => error.code === "REPOSITORY_STATE_STALE",
  );

  const freshList = await setupResult.service.list();
  const main = freshList.items.find((item) => item.isMain);
  assert.equal((await setupResult.service.moveToMainPreflight({ worktreeId: main.id })).blockers.includes("main-worktree"), true);
  await assert.rejects(
    () => setupResult.service.moveToMain({ worktreeId: main.id, expectedSnapshotId: freshList.snapshotId, confirm: true }),
    (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE",
  );
  await assert.rejects(
    () => setupResult.service.moveToMainPreflight({ worktreeId: "repo:missing" }),
    (error) => error.code === "REPOSITORY_WORKTREE_NOT_FOUND",
  );
});

test("worktree moves are refused while the main worktree hosts a running session", async () => {
  const fixture = createGitFixture();
  const setupResult = setup(fixture);
  const state = await setupResult.resolve();
  const created = await setupResult.service.create({ mode: "new-branch", branchName: "feature/occupied-main", startRef: "HEAD", expectedSnapshotId: state.context.snapshotId });
  const targetPath = managedPath(setupResult.managedRoot, created.worktreeId);

  const occupiedMain = await setupResult.service.moveToMainPreflight({ worktreeId: created.worktreeId });
  assert.equal(occupiedMain.canMove, false);
  assert.deepEqual(occupiedMain.blockers, ["main-session-occupied"]);
  const listed = await setupResult.service.list();
  await assert.rejects(
    () => setupResult.service.moveToMain({ worktreeId: created.worktreeId, expectedSnapshotId: listed.snapshotId, confirm: true }),
    (error) => error.code === "REPOSITORY_WORKTREE_UNSAFE",
  );
  assert.equal(fixture.git(["branch", "--show-current"]), "main");
  assert.equal(fs.existsSync(targetPath), true);
  assert.equal(fixture.git(["stash", "list"]), "");

  // The blocker clears as soon as the main worktree has no live session.
  setupResult.aiSessions[0].status = "failed";
  assert.equal((await setupResult.service.moveToMainPreflight({ worktreeId: created.worktreeId })).canMove, true);
});

test("workspace worktree routes create an attached or detached worktree for the selected branch", async () => {
  const fixture = createGitFixture();
  fixture.git(["branch", "feature/free"]);
  const app = require("fastify")();
  registerRepositoryRoutes(app, {
    appRuntime: { getSession: () => undefined, listSessions: () => [] },
    aiSessions: { get: () => undefined, boundSnapshot: (sessions) => ({ sessions }) },
    aiSessionCreate: { completedResult: () => undefined },
    managedWorktreesRoot: path.join(fixture.base, "managed-worktrees"),
    workspaceRoots: [fixture.base],
  });
  try {
    const cwd = { type: "runtime-path", path: fixture.root };
    const inspect = await app.inject({ method: "POST", url: "/api/repository/ai-session-workspace/inspect", payload: { cwd } });
    assert.equal(inspect.statusCode, 200, JSON.stringify(inspect.json()));
    const snapshotId = inspect.json().data.snapshotId;

    const detached = await app.inject({
      method: "POST",
      url: "/api/repository/workspace/worktrees",
      payload: { cwd, worktree: { mode: "existing-branch", branchName: "main", expectedSnapshotId: snapshotId } },
    });
    assert.equal(detached.statusCode, 200, JSON.stringify(detached.json()));
    const detachedItem = detached.json().data.worktrees.items.find((item) => item.id === detached.json().data.worktreeId);
    assert.equal(detachedItem.head.state, "detached");
    assert.equal(detachedItem.head.oid, fixture.git(["rev-parse", "main"]));

    const attached = await app.inject({
      method: "POST",
      url: "/api/repository/workspace/worktrees",
      payload: { cwd, worktree: { mode: "existing-branch", branchName: "feature/free", expectedSnapshotId: snapshotId } },
    });
    assert.equal(attached.statusCode, 200, JSON.stringify(attached.json()));
    const attachedItem = attached.json().data.worktrees.items.find((item) => item.id === attached.json().data.worktreeId);
    assert.equal(attachedItem.head.state, "branch");
    assert.equal(attachedItem.head.branch, "feature/free");
  } finally {
    await app.close();
  }
});

test("creation mention API searches the selected cwd or existing worktree without a session", async () => {
  const fixture = createGitFixture();
  fixture.write("src/current-only.ts", "current\n");
  fixture.commit("current mention file");
  const managedRoot = path.join(fixture.base, "managed-worktrees");
  const app = require("fastify")();
  registerRepositoryRoutes(app, {
    appRuntime: { getSession: () => undefined, listSessions: () => [] },
    aiSessions: { get: () => undefined, boundSnapshot: (sessions) => ({ sessions }) },
    aiSessionCreate: { completedResult: () => undefined },
    managedWorktreesRoot: managedRoot,
    workspaceRoots: [fixture.base],
  });
  try {
    const cwd = { type: "runtime-path", path: fixture.root };
    const inspect = await app.inject({ method: "POST", url: "/api/repository/ai-session-workspace/inspect", payload: { cwd } });
    assert.equal(inspect.statusCode, 200, JSON.stringify(inspect.json()));
    const workspace = inspect.json().data;
    const created = await app.inject({
      method: "POST",
      url: "/api/repository/workspace/worktrees",
      payload: { cwd, worktree: { mode: "new-branch", branchName: "feature/mentions", startRef: "HEAD", expectedSnapshotId: workspace.snapshotId } },
    });
    assert.equal(created.statusCode, 200, JSON.stringify(created.json()));
    const worktreeId = created.json().data.worktreeId;
    const worktreePath = managedPath(managedRoot, worktreeId);
    fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
    fs.writeFileSync(path.join(worktreePath, "src", "worktree-only.ts"), "worktree\n");

    const current = await app.inject({
      method: "POST",
      url: "/api/repository/ai-session-workspace/mentions/files",
      payload: { cwd, query: "current-only" },
    });
    assert.equal(current.statusCode, 200, JSON.stringify(current.json()));
    assert.equal("sessionId" in current.json().data, false);
    assert.deepEqual(current.json().data.candidates, [{ kind: "file", name: "current-only.ts", path: "src/current-only.ts" }]);

    const worktree = await app.inject({
      method: "POST",
      url: "/api/repository/ai-session-workspace/mentions/files",
      payload: {
        cwd,
        workspaceSelection: { type: "worktree", repositoryContextId: workspace.repositoryContextId, worktreeId },
        query: "  worktree-only  ",
      },
    });
    assert.equal(worktree.statusCode, 200, JSON.stringify(worktree.json()));
    assert.equal("sessionId" in worktree.json().data, false);
    assert.equal(worktree.json().data.cwd, fs.realpathSync(worktreePath));
    assert.deepEqual(worktree.json().data.candidates, [{ kind: "file", name: "worktree-only.ts", path: "src/worktree-only.ts" }]);

    const stale = await app.inject({
      method: "POST",
      url: "/api/repository/ai-session-workspace/mentions/files",
      payload: {
        cwd,
        workspaceSelection: { type: "worktree", repositoryContextId: "repo_stale", worktreeId },
        query: "worktree-only",
      },
    });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error.code, "REPOSITORY_STATE_STALE");

    const missing = await app.inject({
      method: "POST",
      url: "/api/repository/ai-session-workspace/mentions/files",
      payload: {
        cwd,
        workspaceSelection: { type: "worktree", repositoryContextId: workspace.repositoryContextId, worktreeId: "wt_missing" },
        query: "worktree-only",
      },
    });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, "REPOSITORY_WORKTREE_NOT_FOUND");

    const fileCwd = path.join(fixture.root, "not-a-directory.txt");
    fs.writeFileSync(fileCwd, "file\n");
    const invalidCwd = await app.inject({
      method: "POST",
      url: "/api/repository/ai-session-workspace/mentions/files",
      payload: { cwd: { type: "runtime-path", path: fileCwd }, query: "current-only" },
    });
    assert.equal(invalidCwd.statusCode, 400);
    assert.equal(invalidCwd.json().error.code, "REPOSITORY_CWD_INACCESSIBLE");
  } finally {
    await app.close();
  }
});

test("creation mention API preserves AI session workspace errors", async () => {
  const fixture = createGitFixture();
  const app = require("fastify")();
  registerRepositoryRoutes(app, {
    appRuntime: { getSession: () => undefined, listSessions: () => [] },
    aiSessions: { get: () => undefined, boundSnapshot: (sessions) => ({ sessions }) },
    aiSessionCreate: { completedResult: () => undefined },
    managedWorktreesRoot: path.join(fixture.base, "managed-worktrees"),
    workspaceRoots: [fixture.base],
    workspaceMentions: {
      async searchWorkspaceFiles() {
        throw Object.assign(new Error("AI session working directory does not exist."), {
          code: "AI_SESSION_CWD_NOT_FOUND",
          statusCode: 409,
        });
      },
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/repository/ai-session-workspace/mentions/files",
      payload: { cwd: { type: "runtime-path", path: fixture.root }, query: "main" },
    });
    assert.equal(response.statusCode, 409);
    assert.deepEqual(response.json().error, {
      code: "AI_SESSION_CWD_NOT_FOUND",
      message: "AI session working directory does not exist.",
    });
  } finally {
    await app.close();
  }
});
