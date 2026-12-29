import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { create as createTar } from "tar";
import {
  ArchiveArtifactError,
  canonicalHttpsArtifactUrl,
  downloadVerifiedArtifact,
  extractTarGzArtifact,
  inspectTarGzArtifact,
  listExtractedFiles,
  replaceDirectoryAtomically,
  safeRelativeArchivePath,
  validateArchiveEntries,
} from "../src/archive-artifact.ts";

function tempRoot(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `task-handoff-${prefix}-`));
}

async function makeArchive(root: string, destination: string, files: Record<string, string>, links: Record<string, string> = {}) {
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(root, ...relative.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
  for (const [relative, linkTarget] of Object.entries(links)) {
    const target = path.join(root, ...relative.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(linkTarget, target);
  }
  await createTar({ cwd: root, file: destination, gzip: true }, ["profile"]);
}

test("archive paths reject absolute paths, traversal, null bytes and links", () => {
  assert.equal(safeRelativeArchivePath("./a/b.txt"), "a/b.txt");
  assert.equal(safeRelativeArchivePath("../a"), undefined);
  assert.equal(safeRelativeArchivePath("/tmp/a"), undefined);
  assert.equal(safeRelativeArchivePath("C:/tmp/a"), undefined);
  assert.throws(
    () => validateArchiveEntries([{ path: "profile/link", type: "symlink" }]),
    (error: unknown) => error instanceof ArchiveArtifactError && error.code === "unsafe_archive",
  );
});

test("HTTPS artifact URLs require a canonical path", () => {
  assert.equal(canonicalHttpsArtifactUrl("https://images.thandoff.com/a/profile.tar.gz")?.toString(), "https://images.thandoff.com/a/profile.tar.gz");
  assert.equal(canonicalHttpsArtifactUrl("http://images.thandoff.com/a"), undefined);
  assert.equal(canonicalHttpsArtifactUrl("https://images.thandoff.com/a?signature=x"), undefined);
  assert.equal(canonicalHttpsArtifactUrl("https://user:pass@images.thandoff.com/a"), undefined);
});

test("tar.gz inspection and extraction keep only the required root prefixes", async () => {
  const root = tempRoot("archive-artifact");
  const source = path.join(root, "source");
  const artifact = path.join(root, "profile.tar.gz");
  const destination = path.join(root, "extracted");
  try {
    fs.mkdirSync(source, { recursive: true });
    await makeArchive(source, artifact, {
      "profile/prompt/core.md": "core prompt",
      "profile/skills/demo/SKILL.md": "demo skill",
      "profile/ignored/secret.txt": "skip me",
    });
    const inspected = await inspectTarGzArtifact(artifact, {
      rootDirectory: "profile",
      includePrefixes: ["prompt", "skills"],
    });
    assert.deepEqual(inspected.entries, ["prompt/core.md", "skills/demo/SKILL.md"]);
    fs.mkdirSync(destination);
    await extractTarGzArtifact(artifact, destination, {
      rootDirectory: "profile",
      includePrefixes: ["prompt", "skills"],
    });
    assert.deepEqual(listExtractedFiles(destination), ["prompt/core.md", "skills/demo/SKILL.md"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tar.gz extraction rejects symbolic links", async () => {
  const root = tempRoot("archive-link");
  const source = path.join(root, "source");
  const artifact = path.join(root, "profile.tar.gz");
  const destination = path.join(root, "extracted");
  try {
    fs.mkdirSync(source, { recursive: true });
    await makeArchive(source, artifact, { "profile/prompt/core.md": "core" }, { "profile/prompt/link": "../../outside" });
    fs.mkdirSync(destination);
    await assert.rejects(
      extractTarGzArtifact(artifact, destination, { rootDirectory: "profile" }),
      (error: unknown) => error instanceof ArchiveArtifactError && error.code === "unsafe_archive",
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artifact download verifies exact SHA-256 and rejects unsafe redirects", async () => {
  const root = tempRoot("archive-download");
  try {
    const body = Buffer.from("verified artifact");
    const sha256 = crypto.createHash("sha256").update(body).digest("hex");
    const destination = path.join(root, "artifact.bin");
    const result = await downloadVerifiedArtifact({
      url: "https://images.thandoff.com/artifact.bin",
      destination,
      sha256,
      fetcher: (async () => new Response(body, { status: 200 })) as typeof fetch,
    });
    assert.equal(result.sha256, sha256);
    assert.equal(fs.readFileSync(destination, "utf8"), "verified artifact");

    const mismatchDestination = path.join(root, "mismatch.bin");
    await assert.rejects(
      downloadVerifiedArtifact({
        url: "https://images.thandoff.com/artifact.bin",
        destination: mismatchDestination,
        sha256: "0".repeat(64),
        fetcher: (async () => new Response(body, { status: 200 })) as typeof fetch,
      }),
      (error: unknown) => error instanceof ArchiveArtifactError && error.code === "checksum_mismatch",
    );

    await assert.rejects(
      downloadVerifiedArtifact({
        url: "https://images.thandoff.com/artifact.bin",
        destination: path.join(root, "redirect.bin"),
        sha256,
        fetcher: (async () => new Response(null, { status: 302, headers: { location: "http://example.com/artifact.bin" } })) as typeof fetch,
      }),
      (error: unknown) => error instanceof ArchiveArtifactError && error.code === "invalid_artifact_url",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("artifact download times out instead of waiting for a stalled response body", async () => {
  const root = tempRoot("archive-download-timeout");
  try {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
    const started = Date.now();
    await assert.rejects(
      downloadVerifiedArtifact({
        url: "https://images.thandoff.com/stalled.bin",
        destination: path.join(root, "stalled.bin"),
        sha256: "0".repeat(64),
        maxArtifactBytes: 1024,
        totalTimeoutMs: 1_000,
        idleTimeoutMs: 20,
        fetcher: (async () => new Response(stalled, { status: 200 })) as typeof fetch,
      }),
      (error: unknown) => error instanceof ArchiveArtifactError && error.code === "download_timeout" && error.retryable,
    );
    assert.ok(Date.now() - started < 5_000);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("atomic directory replacement restores the old directory when the new rename fails", async () => {
  const root = tempRoot("archive-replace");
  try {
    const target = path.join(root, "target");
    const staging = path.join(root, "missing-staging");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "old.txt"), "old");
    await assert.rejects(replaceDirectoryAtomically(target, staging, { platform: "linux" }), /previous installation restored/);
    assert.equal(fs.readFileSync(path.join(target, "old.txt"), "utf8"), "old");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function swapFixture(context: test.TestContext) {
  const root = tempRoot("managed-swap");
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "app");
  const staging = path.join(root, ".staging", "job", "root");
  fs.mkdirSync(target);
  fs.mkdirSync(staging, { recursive: true });
  fs.writeFileSync(path.join(target, "version"), "old");
  fs.writeFileSync(path.join(staging, "version"), "new");
  const version = () => fs.readFileSync(path.join(target, "version"), "utf8");
  const rename = fs.promises.rename;
  const warnings: string[] = [];
  const delays: number[] = [];
  const options = {
    platform: "win32" as const,
    wait: async (milliseconds: number) => { delays.push(milliseconds); },
    log: (message: string) => warnings.push(message),
  };
  return { root, target, staging, version, rename, warnings, delays, options };
}

for (const [code, lockedMs] of [["EPERM", 5_000], ["EBUSY", 20_000], ["EACCES", 31_000]] as const) {
  test(`Windows ${code} for ${lockedMs}ms never moves the old install while preparing`, async (context) => {
    const { target, staging, version, rename, options, delays, warnings } = swapFixture(context);
    const elapsed = () => delays.reduce((total, current) => total + current, 0);
    context.mock.method(fs.promises, "rename", async (source: string, destination: string) => {
      if (source === staging && elapsed() < lockedMs) {
        assert.equal(version(), "old");
        throw Object.assign(new Error("locked exe"), { code });
      }
      return rename(source, destination);
    });
    const operation = replaceDirectoryAtomically(target, staging, options);
    if (lockedMs > 30_000) {
      await assert.rejects(operation, /prepare.*EACCES after 30000ms/);
      assert.equal(elapsed(), 30_000);
      assert.equal(version(), "old");
    } else {
      await operation;
      assert.equal(version(), "new");
    }
    assert.deepEqual(delays.slice(0, 6), [100, 200, 400, 800, 1600, 2000]);
    assert.ok(Math.max(...delays) <= 2000);
    assert.match(warnings[0], new RegExp(`prepare.*${code}`));
  });
}

test("a short failed switch leaves an independent retry budget for rollback", async (context) => {
  const { target, staging, version, rename, options, delays } = swapFixture(context);
  let rollbacks = 0;
  context.mock.method(fs.promises, "rename", async (source: string, destination: string) => {
    if (destination === target && (path.basename(source) === "ready" || rollbacks++ === 0)) {
      throw Object.assign(new Error("in use"), { code: "EBUSY" });
    }
    return rename(source, destination);
  });
  await assert.rejects(replaceDirectoryAtomically(target, staging, options), /replace.*700ms.*previous installation restored/);
  assert.deepEqual(delays, [100, 200, 400, 100]);
  assert.equal(version(), "old");
});

test("rollback leaves an unexpected target untouched and reports the recovery path", async (context) => {
  const { target, staging, version, rename, options, delays } = swapFixture(context);
  let backup = "";
  context.mock.method(fs.promises, "rename", async (source: string, destination: string) => {
    if (source === target) backup = destination;
    if (destination === target) {
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "version"), "unexpected");
      throw Object.assign(new Error("switch failed"), { code: "EIO" });
    }
    return rename(source, destination);
  });
  await assert.rejects(replaceDirectoryAtomically(target, staging, options), (error: Error) => {
    assert.match(error.message, /switch failed.*rollback failed/);
    return error.message.endsWith(`Recovery path: ${backup}`);
  });
  assert.equal(version(), "unexpected");
  assert.equal(fs.readFileSync(path.join(backup, "version"), "utf8"), "old");
  assert.deepEqual(delays, []);
});

test("backup cleanup cannot fail a committed switch", async (context) => {
  const { target, staging, version, options, warnings } = swapFixture(context);
  context.mock.method(fs.promises, "rm", async () => { throw Object.assign(new Error("backup busy"), { code: "EBUSY" }); });
  await replaceDirectoryAtomically(target, staging, options);
  assert.equal(version(), "new");
  assert.match(warnings[0], /cleanup.*previous-.*backup busy/);
});
