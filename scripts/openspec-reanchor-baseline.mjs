#!/usr/bin/env node
/**
 * current-1 兼容基线自动锚定（openspec change refactor-runtime-adapter-registry，D6）。
 *
 * 从 main 可达的稳定发布选择兼容基线；指定 --current 时取低于目标的最新发布，
 * 未指定目标时取最新发布。不能通过版本号算术推测不存在的发布。
 *
 * 标记语法：`<!-- baseline:current-1 -->v0.0.39<!-- /baseline -->`
 *
 * 用法：
 *   node scripts/openspec-reanchor-baseline.mjs            # 重锚
 *   node scripts/openspec-reanchor-baseline.mjs --check    # 校验，不一致时非零退出
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";

export const BASELINE_MARKER_START = "<!-- baseline:current-1 -->";
export const BASELINE_MARKER_END = "<!-- /baseline -->";
const MARKER_PATTERN = /<!--\s*baseline:current-1\s*-->[\s\S]*?<!--\s*\/baseline\s*-->/g;

/** reachableTags must come from git --merged main, never from all repository tags. */
export function computeBaselineVersion(version, reachableTags) {
  const target = version == null ? undefined : semver.valid(version);
  if (version != null && !target) throw new Error(`Unsupported release version: ${version}`);
  const releases = (reachableTags ?? [])
    .filter((tag) => /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag))
    .map((tag) => semver.valid(tag))
    .filter((tag) => tag && (!target || semver.lt(tag, target)))
    .sort(semver.rcompare);
  if (!releases.length) throw new Error(`No stable release reachable from main${target ? ` below ${target}` : ""}. Fetch main and its release tags.`);
  return releases[0];
}

/** 只改写基线条目内的版本号；标记块外文本保持不变。 */
export function rewriteBaselineMarkers(content, baseline) {
  const replacement = `${BASELINE_MARKER_START}v${baseline}${BASELINE_MARKER_END}`;
  let changed = false;
  const next = content.replace(MARKER_PATTERN, (match) => {
    if (match === replacement) return match;
    changed = true;
    return replacement;
  });
  return { changed, content: next };
}

/** 列出 `openspec/changes` 下所有变更文档（跳过 `archive`）。 */
export function baselineMarkedFiles(root) {
  const base = path.join(root, "openspec", "changes");
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "archive") continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.name.endsWith(".md")) files.push(absolute);
    }
  };
  walk(base);
  return files.sort();
}

export function resolveReleaseBaseline(root, explicit) {
  const tags = execFileSync("git", ["tag", "--merged", "main", "--list", "v[0-9]*"], { cwd: root, encoding: "utf8" })
    .trim().split("\n");
  const baseline = computeBaselineVersion(explicit, tags);
  const tag = `v${baseline}`;
  const commit = execFileSync("git", ["rev-parse", `${tag}^{commit}`], { cwd: root, encoding: "utf8" }).trim();
  return { current: explicit == null ? undefined : semver.valid(explicit), baseline, tag, commit };
}

export function anchorBaseline({ root, current, check = false }) {
  const resolved = resolveReleaseBaseline(root, current);
  const { baseline } = resolved;
  const changedFiles = [];
  for (const file of baselineMarkedFiles(root)) {
    const content = fs.readFileSync(file, "utf8");
    const { changed, content: next } = rewriteBaselineMarkers(content, baseline);
    if (!changed) continue;
    changedFiles.push(path.relative(root, file));
    if (!check) fs.writeFileSync(file, next);
  }
  return { ...resolved, changedFiles, check };
}

function parseArgs(argv) {
  const args = { check: false, root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), current: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--check") args.check = true;
    else if (value === "--root") args.root = path.resolve(argv[++index] ?? ".");
    else if (value === "--current") {
      args.current = argv[++index];
      if (!args.current) throw new Error("--current requires a target version");
    }
    else throw new Error(`Unknown argument: ${value}`);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = anchorBaseline(args);
  if (args.check && result.changedFiles.length) {
    console.error(JSON.stringify({
      message: "openspec current-1 baseline is stale",
      baseline: `v${result.baseline}`,
      current: result.current ? `v${result.current}` : null,
      commit: result.commit,
      files: result.changedFiles,
      hint: "Run `node scripts/openspec-reanchor-baseline.mjs` to re-anchor.",
    }));
    process.exit(1);
  }
  console.log(JSON.stringify({
    message: args.check ? "openspec current-1 baseline is up to date" : "openspec current-1 baseline anchored",
    baseline: `v${result.baseline}`,
    current: result.current ? `v${result.current}` : null,
    commit: result.commit,
    updated: result.changedFiles.length,
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
