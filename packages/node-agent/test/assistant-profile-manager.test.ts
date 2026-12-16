import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { create as createTar } from "tar";
import { AssistantProfileManager } from "../src/assistant-profile/manager.ts";
import { DEFAULT_ASSISTANT_PROFILE_URL } from "../src/assistant-profile/schema.ts";
import { composeAssistantPrompt, sha256, sha256File, skillDigest } from "../src/assistant-profile/digest.ts";
import { assistantProfilePaths, loadInstalledAssistantProfile, readVerifiedAssistantProfileDirectory } from "../src/assistant-profile/store.ts";

type SkillInput = { name: string; version?: string; contents: string };

function tempRoot(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `task-handoff-${prefix}-`));
}

function writeProfileDirectory(root: string, input: {
  version: string;
  minNodeAgentVersion?: string;
  prompt: string;
  skills: SkillInput[];
  manifest?: boolean;
}) {
  fs.mkdirSync(path.join(root, "prompt"), { recursive: true });
  fs.writeFileSync(path.join(root, "prompt", "00-core.md"), input.prompt);
  for (const skill of input.skills) {
    fs.mkdirSync(path.join(root, "skills", skill.name), { recursive: true });
    fs.writeFileSync(path.join(root, "skills", skill.name, "SKILL.md"), skill.contents);
  }
  const manifest = {
    schemaVersion: 1 as const,
    profileId: "th-assistant" as const,
    profileVersion: input.version,
    minNodeAgentVersion: input.minNodeAgentVersion || "0.0.1",
    promptFiles: ["prompt/00-core.md"],
    promptSha256: sha256(composeAssistantPrompt(root, ["prompt/00-core.md"])),
    skills: input.skills.map((skill) => ({
      name: skill.name,
      version: skill.version || "1.0.0",
      path: `skills/${skill.name}`,
      sha256: skillDigest(root, { name: skill.name, path: `skills/${skill.name}` }),
    })),
  };
  if (input.manifest !== false) fs.writeFileSync(path.join(root, "profile.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

async function buildRemoteRelease(root: string, sourceRoot: string, manifestInput: ReturnType<typeof writeProfileDirectory>) {
  const staging = path.join(root, "staging");
  fs.mkdirSync(staging, { recursive: true });
  fs.cpSync(path.join(sourceRoot, "prompt"), path.join(staging, "profile", "prompt"), { recursive: true });
  fs.cpSync(path.join(sourceRoot, "skills"), path.join(staging, "profile", "skills"), { recursive: true });
  const bundlePath = path.join(root, "profile.tar.gz");
  await createTar({ cwd: staging, file: bundlePath, gzip: true, portable: true, noMtime: true }, ["profile"]);
  const bundle = fs.readFileSync(bundlePath);
  const manifest = {
    ...manifestInput,
    bundle: {
      url: "https://docs.example.test/assistant-skills/v1/profiles/" + manifestInput.profileVersion + "/profile.tar.gz",
      sha256: sha256(bundle),
      sizeBytes: bundle.byteLength,
    },
  };
  const body = `${JSON.stringify(manifest, null, 2)}\n`;
  return { manifest, body, bundle };
}

function fetchForRelease(release: { body: string; bundle: Buffer }) {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/manifest.json")) {
      return new Response(release.body, { status: 200, headers: { etag: '"profile-v-1"', "content-type": "application/json" } });
    }
    if (url.endsWith("/profile.tar.gz")) {
      return new Response(release.bundle, { status: 200, headers: { "content-length": String(release.bundle.byteLength) } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

async function setup() {
  const root = tempRoot("assistant-profile-manager");
  const baselineDir = path.join(root, "baseline");
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(baselineDir, { recursive: true });
  writeProfileDirectory(baselineDir, {
    version: "2026.12.1",
    prompt: "Baseline TH Assistant prompt.",
    skills: [
      { name: "taskhandoff", contents: "# TaskHandoff baseline\n" },
      { name: "obsolete", contents: "# Obsolete\n" },
    ],
  });
  return { root, baselineDir, workspace };
}

function managerFor(
  context: Awaited<ReturnType<typeof setup>>,
  fetchImpl?: typeof fetch,
  overrides: Partial<ConstructorParameters<typeof AssistantProfileManager>[0]> = {},
) {
  return new AssistantProfileManager({
    workspacePath: context.workspace,
    baselineDir: context.baselineDir,
    nodeAgentVersion: "0.0.25-local.20261130.10",
    url: "https://docs.example.test/assistant-skills/v1/manifest.json",
    fetchImpl,
    ...overrides,
  });
}

test("baseline profile initialization is idempotent and installs the prompt and skills only in the assistant workspace", async () => {
  const context = await setup();
  try {
    const manager = managerFor(context);
    const first = await manager.initialize();
    assert.equal(first.record.source, "baseline");
    assert.match(manager.currentPrompt(), /Baseline TH Assistant prompt/);
    assert.equal(fs.readFileSync(path.join(context.workspace, ".agents", "skills", "taskhandoff", "SKILL.md"), "utf8"), "# TaskHandoff baseline\n");
    assert.equal(fs.existsSync(path.join(context.workspace, ".th-assistant", "profile.json")), true);

    const second = managerFor(context);
    const initialized = await second.initialize();
    assert.equal(initialized.record.source, "baseline");
    assert.equal(loadInstalledAssistantProfile(context.workspace)?.record.profileVersion, "2026.12.1");
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("a missing baseline is reported as a refresh failure instead of rejecting", async () => {
  const context = await setup();
  try {
    const manager = new AssistantProfileManager({
      workspacePath: context.workspace,
      baselineDir: path.join(context.root, "missing-baseline"),
      nodeAgentVersion: "0.0.25-local.20261130.10",
      url: "https://docs.example.test/assistant-skills/v1/manifest.json",
    });

    const result = await manager.refreshNow();

    assert.equal(result.status, "failed");
    assert.match(result.status === "failed" ? result.error : "", /Assistant profile directory is missing/);
    assert.equal(manager.status().ready, false);
    assert.equal(manager.status().consecutiveFailures, 1);
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("scheduled refresh survives a missing baseline and enters backoff", async () => {
  const context = await setup();
  try {
    const manager = new AssistantProfileManager({
      workspacePath: context.workspace,
      baselineDir: path.join(context.root, "missing-baseline"),
      nodeAgentVersion: "0.0.25-local.20261130.10",
      url: "https://docs.example.test/assistant-skills/v1/manifest.json",
      initialDelayMs: 1,
      refreshIntervalMs: 1_000,
    });

    manager.start();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    manager.stop();

    assert.equal(manager.status().consecutiveFailures, 1);
    assert.match(manager.status().lastError || "", /Assistant profile directory is missing/);
    assert.equal(manager.status().nextCheckAt, undefined);
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("remote profile update replaces product skills, preserves user skills, and persists the active version", async () => {
  const context = await setup();
  try {
    fs.mkdirSync(path.join(context.workspace, ".agents", "skills", "custom"), { recursive: true });
    fs.writeFileSync(path.join(context.workspace, ".agents", "skills", "custom", "SKILL.md"), "# User skill\n");

    const remoteRoot = path.join(context.root, "remote");
    fs.mkdirSync(remoteRoot, { recursive: true });
    const manifest = writeProfileDirectory(remoteRoot, {
      version: "2026.12.2",
      prompt: "Updated TH Assistant prompt.",
      skills: [{ name: "taskhandoff", contents: "# TaskHandoff updated\n" }],
      manifest: false,
    });
    const release = await buildRemoteRelease(context.root, remoteRoot, manifest);
    const manager = managerFor(context, fetchForRelease(release));
    await manager.initialize();
    const result = await manager.refreshNow();
    assert.equal(result.status, "updated");
    assert.match(manager.currentPrompt(), /Updated TH Assistant prompt/);
    assert.equal(fs.readFileSync(path.join(context.workspace, ".agents", "skills", "taskhandoff", "SKILL.md"), "utf8"), "# TaskHandoff updated\n");
    assert.equal(fs.readFileSync(path.join(context.workspace, ".agents", "skills", "custom", "SKILL.md"), "utf8"), "# User skill\n");
    assert.equal(fs.existsSync(path.join(context.workspace, ".agents", "skills", "obsolete")), false);
    const record = loadInstalledAssistantProfile(context.workspace)?.record;
    assert.equal(record?.source, "remote");
    assert.equal(record?.profileVersion, "2026.12.2");
    assert.equal(record?.remoteEtag, '"profile-v-1"');
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("bundle checksum failures keep the active profile", async () => {
  const context = await setup();
  try {
    const manager = managerFor(context);
    await manager.initialize();
    const remoteRoot = path.join(context.root, "remote");
    fs.mkdirSync(remoteRoot, { recursive: true });
    const manifest = writeProfileDirectory(remoteRoot, {
      version: "2026.12.2",
      prompt: "Tampered prompt.",
      skills: [{ name: "taskhandoff", contents: "# Tampered\n" }],
      manifest: false,
    });
    const release = await buildRemoteRelease(context.root, remoteRoot, manifest);
    const badBundle = { ...release, bundle: Buffer.from("replacement") };
    const checksumFailure = await managerFor(context, fetchForRelease(badBundle)).refreshNow();
    assert.equal(checksumFailure.status, "failed");
    assert.equal(loadInstalledAssistantProfile(context.workspace)?.record.profileVersion, "2026.12.1");
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("profile update refuses downgrade and Node Agent versions below the manifest minimum", async () => {
  const context = await setup();
  try {
    const manager = managerFor(context);
    await manager.initialize();
    const downgradeRoot = path.join(context.root, "downgrade");
    fs.mkdirSync(downgradeRoot, { recursive: true });
    const downgradeManifest = writeProfileDirectory(downgradeRoot, {
      version: "2026.12.0",
      prompt: "Downgrade prompt.",
      skills: [{ name: "taskhandoff", contents: "# Downgrade\n" }],
      manifest: false,
    });
    const downgrade = await buildRemoteRelease(context.root, downgradeRoot, downgradeManifest);
    const downgradeResult = await managerFor(context, fetchForRelease(downgrade)).refreshNow();
    assert.equal(downgradeResult.status, "unchanged");
    assert.match(manager.currentPrompt(), /Baseline TH Assistant prompt/);

    const incompatibleRoot = path.join(context.root, "incompatible");
    fs.mkdirSync(incompatibleRoot, { recursive: true });
    const incompatibleManifest = writeProfileDirectory(incompatibleRoot, {
      version: "2026.12.3",
      minNodeAgentVersion: "99.0.0",
      prompt: "Future prompt.",
      skills: [{ name: "taskhandoff", contents: "# Future\n" }],
      manifest: false,
    });
    const incompatible = await buildRemoteRelease(context.root, incompatibleRoot, incompatibleManifest);
    const incompatibleResult = await managerFor(context, fetchForRelease(incompatible)).refreshNow();
    assert.equal(incompatibleResult.status, "incompatible");
    assert.match(manager.currentPrompt(), /Baseline TH Assistant prompt/);
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("local source runs read the latest prompt.md for every new session", async () => {
  const context = await setup();
  try {
    const manager = managerFor(context, undefined, { localSourceRuntime: true });
    await manager.initialize();
    const promptPath = path.join(context.workspace, ".th-assistant", "prompt.md");

    fs.writeFileSync(promptPath, "First live prompt.\n");
    assert.equal(manager.currentPrompt(), "First live prompt.\n");

    fs.writeFileSync(promptPath, "Second live prompt.\n");
    assert.equal(manager.currentPrompt(), "Second live prompt.\n");
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("local source runs preserve edited prompt.md across restarts and disable remote updates", async () => {
  const context = await setup();
  try {
    const manager = managerFor(context, undefined, { localSourceRuntime: true });
    await manager.initialize();
    const promptPath = path.join(context.workspace, ".th-assistant", "prompt.md");
    fs.writeFileSync(promptPath, "Locally edited prompt.\n");

    assert.equal(loadInstalledAssistantProfile(context.workspace), undefined);
    assert.equal(loadInstalledAssistantProfile(context.workspace, { allowPromptDrift: true })?.prompt, "Locally edited prompt.\n");

    let fetched = false;
    const restarted = managerFor(context, async () => {
      fetched = true;
      return new Response("unexpected", { status: 500 });
    }, { localSourceRuntime: true });
    const initialized = await restarted.initialize();

    assert.equal(initialized.prompt, "Locally edited prompt.\n");
    assert.equal(restarted.currentPrompt(), "Locally edited prompt.\n");
    assert.deepEqual(await restarted.refreshNow(), {
      status: "disabled",
      reason: "Remote assistant-profile updates are disabled for local source runs.",
    });
    restarted.start();
    assert.equal(fetched, false);
    assert.equal(restarted.status().updateConfigured, false);
    assert.equal(restarted.status().nextCheckAt, undefined);
  } finally {
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("the local source runtime environment enables live prompt reads", async () => {
  const context = await setup();
  const previous = process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME;
  process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME = "0";
  try {
    const manager = managerFor(context);
    await manager.initialize();
    const promptPath = path.join(context.workspace, ".th-assistant", "prompt.md");
    fs.writeFileSync(promptPath, "Environment live prompt.\n");

    assert.equal(manager.currentPrompt(), "Environment live prompt.\n");
    assert.equal(manager.status().updateConfigured, false);
  } finally {
    if (previous === undefined) delete process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME;
    else process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME = previous;
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("packaged desktop runs keep using the verified prompt snapshot", async () => {
  const context = await setup();
  const previous = process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME;
  process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME = "1";
  try {
    const manager = managerFor(context);
    await manager.initialize();
    fs.writeFileSync(path.join(context.workspace, ".th-assistant", "prompt.md"), "Unverified live edit.\n");

    assert.match(manager.currentPrompt(), /Baseline TH Assistant prompt/);
    assert.equal(loadInstalledAssistantProfile(context.workspace), undefined);
  } finally {
    if (previous === undefined) delete process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME;
    else process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME = previous;
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("independent node-agent runs keep using the verified prompt snapshot", async () => {
  const context = await setup();
  const previous = process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME;
  delete process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME;
  try {
    const manager = managerFor(context);
    await manager.initialize();
    fs.writeFileSync(path.join(context.workspace, ".th-assistant", "prompt.md"), "Unverified live edit.\n");

    assert.match(manager.currentPrompt(), /Baseline TH Assistant prompt/);
    assert.equal(manager.status().updateConfigured, true);
  } finally {
    if (previous === undefined) delete process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME;
    else process.env.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME = previous;
    fs.rmSync(context.root, { recursive: true, force: true });
  }
});

test("the bundled assistant profile manifest matches its prompt and skills", () => {
  const bundled = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../assistant-profile");
  const verified = readVerifiedAssistantProfileDirectory(bundled);
  assert.equal(verified.manifest.profileId, "th-assistant");
  assert.deepEqual(verified.manifest.skills.map((skill) => skill.name), ["taskhandoff"]);
  assert.doesNotMatch(
    composeAssistantPrompt(bundled, verified.manifest.promptFiles),
    /openspec/i,
  );
});

test("baseline profile files are verified before installation", () => {
  const context = tempRoot("assistant-profile-baseline");
  try {
    const baselineDir = path.join(context, "baseline");
    fs.mkdirSync(baselineDir, { recursive: true });
    writeProfileDirectory(baselineDir, {
      version: "2026.12.1",
      prompt: "Verified prompt.",
      skills: [{ name: "taskhandoff", contents: "# Verified\n" }],
    });
    assert.equal(readVerifiedAssistantProfileDirectory(baselineDir).manifest.profileVersion, "2026.12.1");
    fs.writeFileSync(path.join(baselineDir, "skills", "taskhandoff", "SKILL.md"), "# Changed\n");
    assert.throws(() => readVerifiedAssistantProfileDirectory(baselineDir), (error: unknown) =>
      (error as { code?: string }).code === "ASSISTANT_PROFILE_SKILL_DIGEST_MISMATCH");
    const paths = assistantProfilePaths(path.join(context, "workspace"));
    assert.equal(paths.skills, path.join(context, "workspace", ".agents", "skills"));
    assert.equal(sha256File(path.join(baselineDir, "prompt", "00-core.md")).length, 64);
  } finally {
    fs.rmSync(context, { recursive: true, force: true });
  }
});

test("the packaged distribution URL enables remote profile checks by default", () => {
  const previousUrl = process.env.TASK_HANDOFF_ASSISTANT_PROFILE_URL;
  delete process.env.TASK_HANDOFF_ASSISTANT_PROFILE_URL;
  try {
    assert.equal(DEFAULT_ASSISTANT_PROFILE_URL, "https://docs.thandoff.com/assistant-skills/v1/manifest.json");
    const manager = new AssistantProfileManager({
      workspacePath: path.join(os.tmpdir(), "task-handoff-assistant-default-profile-workspace"),
      baselineDir: path.join(os.tmpdir(), "task-handoff-assistant-default-profile-baseline"),
      nodeAgentVersion: "0.0.1",
    });
    assert.equal(manager.status().updateConfigured, true);
    manager.stop();
  } finally {
    if (previousUrl === undefined) delete process.env.TASK_HANDOFF_ASSISTANT_PROFILE_URL;
    else process.env.TASK_HANDOFF_ASSISTANT_PROFILE_URL = previousUrl;
  }
});
