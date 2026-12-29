import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { AppManagementOperation, AppManagementProgress, FinalComputerCapabilities } from "@task-handoff/protocol/control-plane";
import { resolveExecutable } from "@task-handoff/core/core/executable-resolver";
import { commandInvocation, quoteCommandInterpreterArgument } from "@task-handoff/core/core/command-invocation";
import { CommandOutputDecoder, isWindowsInterpreter } from "@task-handoff/core/core/command-output";
import { managedNativeAppRoot, readNativeAppManifest, validNativePackageIntegrity, type NativeAppManifest } from "@task-handoff/app-runtime";
import type { ArchiveInstallRecipe, InstallRecipe, NativePackageInstallRecipe, NodePackageInstallRecipe, SystemPackageInstallRecipe } from "@task-handoff/app-runtime/types";
import { atomicWriteJsonSync } from "@task-handoff/core/storage/atomic-write";
import { extract as extractTar, list as listTarForXz, type ReadEntry } from "tar";
import type { AppInstallEnvironmentManager, AppInstallExecutionPolicy } from "./app-install-environment";

import { commitArchiveTransaction } from "./archive-transaction";
import {
  ArchiveArtifactError,
  DEFAULT_ARCHIVE_MAX_BYTES,
  createArchiveValidator as createSharedArchiveValidator,
  canonicalHttpsArtifactUrl,
  cleanupDirectory,
  downloadVerifiedArtifact,
  extractTarGzArtifact,
  fetchHttpsArtifactResponse,
  inspectTarGzArtifact,
  listExtractedFiles,
  replaceDirectoryAtomically,
  safeRelativeArchivePath as safeSharedRelativeArchivePath,
  validateArchiveEntries as validateSharedArchiveEntries,
} from "@task-handoff/runtime-shared/archive-artifact";

const MAX_LOG_CHARS = 8_192;
const MAX_ARCHIVE_BYTES = DEFAULT_ARCHIVE_MAX_BYTES;
const NPM_REGISTRY_PROBE_TIMEOUT_MS = 3_000;
const DOWNLOAD_TOTAL_TIMEOUT_MS = 10 * 60_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_NPM_REGISTRIES = ["https://registry.npmjs.org", "https://registry.npmmirror.com"] as const;
const RETRYABLE_NPM_ERROR_CODES = new Set([
  "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND",
  "EPIPE", "ERR_SOCKET_TIMEOUT", "ETIMEDOUT", "FETCH_ERROR", "E500", "E502", "E503", "E504",
]);
const PACKAGE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9+._:@/-]{0,199}$/;
const NODE_PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]{0,99}\/)?[a-z0-9][a-z0-9._-]{0,99}$/i;
const NODE_PACKAGE_VERSION = /^[a-zA-Z0-9][a-zA-Z0-9+._-]{0,120}$/;
const MANAGED_NODE_PACKAGE_DIR = "node-package";

export class AppRecipeExecutionError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.name = "AppRecipeExecutionError";
    this.code = code;
    this.retryable = retryable;
  }
}

export type AppRecipeCommand = {
  executable: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  terminationGraceMs?: number;
};

export type AppRecipeCommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type AppRecipeCommandHooks = {
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
};

export type AppRecipeExecutionContext = {
  pinned?: boolean;
  appId: string;
  capabilities: FinalComputerCapabilities;
  onPhase?: (phase: string, progress?: AppManagementProgress) => void;
  onCommand?: (command: Pick<AppRecipeCommand, "executable" | "args">) => void;
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
};

export type AppRecipeExecutorOptions = {
  installBaseDir: string;
  stateDir: string;
  installEnvironment?: Pick<AppInstallEnvironmentManager, "createExecutionPolicy">;
  env?: NodeJS.ProcessEnv;
  commandRunner?: (command: AppRecipeCommand, hooks?: AppRecipeCommandHooks) => Promise<AppRecipeCommandResult>;
  fetcher?: typeof fetch;
  downloadTimeoutMs?: number;
  downloadIdleTimeoutMs?: number;
};

function bounded(value: string) {
  return value.length <= MAX_LOG_CHARS ? value : value.slice(value.length - MAX_LOG_CHARS);
}

export function runAppRecipeCommand(command: AppRecipeCommand, hooks: AppRecipeCommandHooks = {}): Promise<AppRecipeCommandResult> {
  return new Promise((resolve, reject) => {
    const detached = process.platform !== "win32";
    const child = spawn(command.executable, command.args, {
      shell: false,
      detached,
      stdio: ["ignore", "pipe", "pipe"],
      ...(command.env ? { env: command.env } : {}),
    });
    const output = { stdout: "", stderr: "" };
    let timedOut = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
    for (const stream of ["stdout", "stderr"] as const) {
      const decoder = new CommandOutputDecoder(isWindowsInterpreter(command.executable));
      const append = (value: string) => {
        if (!value) return;
        output[stream] = bounded(output[stream] + value);
        hooks.onOutput?.(stream, value);
      };
      child[stream].on("data", (chunk: Buffer) => append(decoder.write(chunk)));
      child[stream].once("end", () => append(decoder.end()));
    }
    const timer = setTimeout(() => {
      timedOut = true;
      signalChildProcess(child, detached, "SIGTERM");
      forceKillTimer = setTimeout(() => signalChildProcess(child, detached, "SIGKILL"), command.terminationGraceMs ?? 5_000);
      forceKillTimer.unref?.();
    }, command.timeoutMs);
    timer.unref?.();
    child.once("error", (error) => {
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      reject(new AppRecipeExecutionError("command_start_failed", error.message, true));
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (timedOut) reject(new AppRecipeExecutionError("command_timeout", `App installer command timed out after ${command.timeoutMs}ms.`, true));
      else resolve({ exitCode: exitCode ?? -1, ...output });
    });
  });
}

function signalChildProcess(child: { pid?: number; kill: (signal?: NodeJS.Signals) => boolean }, detached: boolean, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    process.kill(detached ? -child.pid : child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // The process already exited between the timeout and signal delivery.
    }
  }
}

function resolvedCommand(executable: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): AppRecipeCommand {
  const invocation = commandInvocation(executable, args, { env, platform });
  return { executable: invocation.executable, args: invocation.args, env: invocation.env, timeoutMs };
}

function packageCommand(recipe: SystemPackageInstallRecipe, operation: AppManagementOperation, capabilities: FinalComputerCapabilities, env: NodeJS.ProcessEnv, aptOptions: string[] = []): AppRecipeCommand {
  if (!recipe.packages.length || recipe.packages.some((item) => !PACKAGE_NAME.test(item))) {
    throw new AppRecipeExecutionError("invalid_builtin_recipe", "The built-in system package recipe contains an invalid package name.");
  }
  if (!capabilities.installers.includes(recipe.installer)) {
    throw new AppRecipeExecutionError("installer_unavailable", `The ${recipe.installer} installer is unavailable.`);
  }
  const definitions = {
    apt: { executable: "apt-get", install: ["install", "-y", "--no-install-recommends"], update: ["install", "-y", "--only-upgrade", "--no-install-recommends"], uninstall: ["remove", "-y"] },
    dnf: { executable: "dnf", install: ["install", "-y"], update: ["upgrade", "-y"], uninstall: ["remove", "-y"] },
    brew: { executable: "brew", install: ["install"], update: ["upgrade"], uninstall: ["uninstall"] },
  } as const;
  const selected = definitions[recipe.installer];
  const args = [...(recipe.installer === "apt" ? aptOptions : []), ...selected[operation], ...recipe.packages];
  if (capabilities.privilege === "root" || recipe.privilege === "user") {
    return resolvedCommand(selected.executable, args, 15 * 60_000, env, capabilities.platform as NodeJS.Platform);
  }
  if (capabilities.privilege === "passwordless-sudo") {
    return { executable: "sudo", args: ["-n", selected.executable, ...args], timeoutMs: 15 * 60_000 };
  }
  throw new AppRecipeExecutionError("insufficient_privilege", "The controlled instance cannot run this system package recipe.");
}

function aptRefreshCommand(capabilities: FinalComputerCapabilities, recipe: SystemPackageInstallRecipe, aptOptions: string[] = []): AppRecipeCommand {
  if (capabilities.privilege === "root" || recipe.privilege === "user") {
    return { executable: "apt-get", args: [...aptOptions, "update"], timeoutMs: 15 * 60_000 };
  }
  if (capabilities.privilege === "passwordless-sudo") {
    return { executable: "sudo", args: ["-n", "apt-get", ...aptOptions, "update"], timeoutMs: 15 * 60_000 };
  }
  throw new AppRecipeExecutionError("insufficient_privilege", "The controlled instance cannot refresh the apt package index.");
}

function nodePackageCommand(
  recipe: NodePackageInstallRecipe,
  operation: AppManagementOperation,
  capabilities: FinalComputerCapabilities,
  env: NodeJS.ProcessEnv,
  managedPrefix: string | undefined,
  policy: AppInstallExecutionPolicy | undefined,
  npmCacheDir: string,
  registry?: string,
): AppRecipeCommand {
  if (!recipe.packages.length || recipe.packages.some((item) => !NODE_PACKAGE_NAME.test(item))) {
    throw new AppRecipeExecutionError("invalid_builtin_recipe", "The built-in Node package recipe contains an invalid package name.");
  }
  if (recipe.managed && recipe.version !== undefined && !NODE_PACKAGE_VERSION.test(recipe.version)) {
    throw new AppRecipeExecutionError("invalid_builtin_recipe", "The built-in Node package recipe contains an invalid package version.");
  }
  if (!capabilities.installers.includes(recipe.installer)) {
    throw new AppRecipeExecutionError("installer_unavailable", `The ${recipe.installer} installer is unavailable.`);
  }
  const packageSpecs = recipe.managed && recipe.version
    ? recipe.packages.map((item) => `${item}@${recipe.version}`)
    : recipe.packages;
  const args = managedPrefix
    ? ["install", "--prefix", managedPrefix, "--no-save", "--include=optional", "--no-audit", "--no-fund", ...packageSpecs]
    : operation === "uninstall"
      ? ["uninstall", "--global", ...recipe.packages]
      : ["install", "--global", "--include=optional", "--no-audit", "--no-fund", ...packageSpecs];
  const commandEnv: NodeJS.ProcessEnv = {
    ...(policy ? policy.nodeEnvironment(env) : env),
    npm_config_cache: npmCacheDir,
  };
  if (registry) {
    commandEnv.npm_config_registry = registry;
    commandEnv.NPM_CONFIG_REGISTRY = registry;
  }
  const invocation = commandInvocation(recipe.installer, args, {
    env: commandEnv,
    platform: capabilities.platform as NodeJS.Platform,
    // npm is a `.cmd` launcher on Windows even when PATH lookup cannot see it.
    win32ShimWhenUnresolved: true,
  });
  const command: AppRecipeCommand = {
    executable: invocation.executable,
    args: invocation.args,
    env: invocation.env,
    timeoutMs: 15 * 60_000,
  };
  if (managedPrefix || capabilities.privilege === "root" || recipe.privilege === "user") {
    return command;
  }
  if (capabilities.privilege === "passwordless-sudo") {
    const sudoEnvironment = ["PATH", "npm_config_registry", "NPM_CONFIG_REGISTRY", "npm_config_cache"]
      .flatMap((key) => invocation.env[key] === undefined ? [] : [`${key}=${invocation.env[key]}`]);
    return { executable: "sudo", args: ["-n", "env", ...sudoEnvironment, invocation.executable, ...invocation.args], timeoutMs: 15 * 60_000 };
  }
  throw new AppRecipeExecutionError("insufficient_privilege", "The controlled instance cannot run this Node package recipe.");
}

function npmRetirementDirectory(stderr: string, recipe: NodePackageInstallRecipe) {
  if (!/(?:^|\n)npm ERR! code ENOTEMPTY\r?$/m.test(stderr)) return undefined;
  const source = stderr.match(/(?:^|\n)npm ERR! path (.+)\r?$/m)?.[1]?.trim();
  const destination = stderr.match(/(?:^|\n)npm ERR! dest (.+)\r?$/m)?.[1]?.trim();
  if (!source || !destination || !path.isAbsolute(source) || !path.isAbsolute(destination)) return undefined;
  const packageName = recipe.packages.length === 1 ? recipe.packages[0] : undefined;
  const segments = packageName?.split("/").filter(Boolean);
  const leaf = segments?.at(-1);
  if (!segments?.length || !leaf || !source.endsWith(path.join("node_modules", ...segments))) return undefined;
  if (path.dirname(source) !== path.dirname(destination)) return undefined;
  const escapedLeaf = leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`^\\.${escapedLeaf}-[A-Za-z0-9_-]+$`).test(path.basename(destination))) return undefined;
  return destination;
}

function npmRetirementCleanupCommand(command: AppRecipeCommand, destination: string, capabilities: FinalComputerCapabilities): AppRecipeCommand {
  if (capabilities.platform === "win32") {
    return { executable: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", "rmdir", "/s", "/q", quoteCommandInterpreterArgument(destination)], timeoutMs: 60_000 };
  }
  const prefix = command.executable === "sudo" ? ["-n"] : [];
  return command.executable === "sudo"
    ? { executable: "sudo", args: [...prefix, "rm", "-rf", "--", destination], timeoutMs: 60_000 }
    : { executable: "rm", args: ["-rf", "--", destination], timeoutMs: 60_000 };
}

function safeRelativeArchivePath(value: string) {
  return safeSharedRelativeArchivePath(value);
}

function appArchiveError(error: unknown) {
  if (error instanceof AppRecipeExecutionError) return error;
  if (error instanceof ArchiveArtifactError) {
    const code = error.code === "invalid_artifact_url" ? "invalid_builtin_recipe" : error.code;
    const message = code === "checksum_mismatch" ? "Artifact checksum does not match the built-in recipe." : error.message;
    return new AppRecipeExecutionError(code, message, error.retryable);
  }
  return error;
}

export function validateArchiveEntries(entries: Array<{ path: string; type?: "file" | "directory" | "symlink" | "hardlink" }>) {
  try {
    return validateSharedArchiveEntries(entries);
  } catch (error) {
    throw appArchiveError(error);
  }
}

function controlledPath(baseDir: string, relativePath: string) {
  if (path.isAbsolute(relativePath)) throw new AppRecipeExecutionError("invalid_builtin_recipe", "Archive installRoot must be relative to the managed app root.");
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, relativePath);
  if (resolved === base || !resolved.startsWith(`${base}${path.sep}`)) {
    throw new AppRecipeExecutionError("invalid_builtin_recipe", "Archive installRoot escapes the managed app root.");
  }
  return resolved;
}

async function downloadArtifact(
  url: string,
  destination: string,
  verification: { sha256?: string; integrity?: string },
  fetcher: typeof fetch,
  onProgress?: AppRecipeExecutionContext["onPhase"],
  timeouts: { totalMs: number; idleMs: number } = { totalMs: DOWNLOAD_TOTAL_TIMEOUT_MS, idleMs: DOWNLOAD_IDLE_TIMEOUT_MS },
) {
  try {
    await downloadVerifiedArtifact({
      url,
      destination,
      fetcher,
      ...verification,
      maxArtifactBytes: MAX_ARCHIVE_BYTES,
      totalTimeoutMs: timeouts.totalMs,
      idleTimeoutMs: timeouts.idleMs,
      onProgress: ({ receivedBytes, totalBytes }) => onProgress?.("download", {
        current: receivedBytes,
        ...(totalBytes ? { total: totalBytes } : {}),
        unit: "bytes",
      }),
    });
  } catch (error) {
    throw appArchiveError(error);
  }
}
function manifestPath(stateDir: string, appId: string) {
  return path.join(stateDir, "manifests", `${appId}.json`);
}

function walkOwnedFiles(root: string, current = root): string[] {
  try {
    return listExtractedFiles(root, current);
  } catch (error) {
    throw appArchiveError(error);
  }
}

function createArchiveValidator() {
  const validate = createSharedArchiveValidator();
  return (entry: ReadEntry) => {
    try {
      return validate(entry);
    } catch (error) {
      throw appArchiveError(error);
    }
  };
}

async function pipeArchive(recipe: ArchiveInstallRecipe, artifact: string, target: NodeJS.WritableStream, timeoutMs: number) {
  if (recipe.format !== "tar.xz") {
    throw new AppRecipeExecutionError("unsupported_archive_format", `Managed archive format ${recipe.format} is not handled by this path.`);
  }
  const child = spawn("xz", ["-dc", "--", artifact], { shell: false, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  let timedOut = false;
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = bounded(stderr + chunk); });
  const completed = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => code === 0
      ? resolve()
      : reject(new Error(timedOut ? `Archive decompression timed out after ${timeoutMs}ms.` : stderr || `xz exited with code ${code}`)));
  });
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  timer.unref?.();
  try {
    await Promise.all([consumeArchiveStream(child.stdout, target), completed]);
  } catch (error) {
    if (child.exitCode === null) child.kill("SIGKILL");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function consumeArchiveStream(source: NodeJS.ReadableStream & AsyncIterable<Buffer>, target: NodeJS.WritableStream) {
  let targetError: unknown;
  let cleanupCompletionListeners = () => {};
  const completed = new Promise<void>((resolve) => {
    const complete = () => {
      cleanupCompletionListeners();
      resolve();
    };
    const fail = (error: unknown) => {
      targetError = error;
      destroyReadable(source, error);
      complete();
    };
    cleanupCompletionListeners = () => {
      target.off("error", fail);
      target.off("close", complete);
      target.off("finish", complete);
      target.off("end", complete);
    };
    target.once("error", fail);
    target.once("close", complete);
    target.once("finish", complete);
    target.once("end", complete);
  });
  try {
    for await (const chunk of source) {
      if (targetError) throw targetError;
      if (!target.write(chunk)) await waitForDrain(target);
    }
    if (targetError) throw targetError;
    target.end();
    await completed;
    if (targetError) throw targetError;
  } catch (error) {
    abortWritable(target, error);
    throw error;
  } finally {
    cleanupCompletionListeners();
  }
}

function waitForDrain(target: NodeJS.WritableStream) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      target.off("drain", drained);
      target.off("error", failed);
      target.off("close", closed);
    };
    const drained = () => {
      cleanup();
      resolve();
    };
    const failed = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const closed = () => {
      cleanup();
      reject(new Error("Archive parser closed before accepting the complete stream."));
    };
    target.once("drain", drained);
    target.once("error", failed);
    target.once("close", closed);
  });
}

function destroyReadable(source: NodeJS.ReadableStream, error: unknown) {
  const destroy = (source as NodeJS.ReadableStream & { destroy?: (error?: Error) => void }).destroy;
  if (typeof destroy === "function") destroy.call(source, error instanceof Error ? error : new Error(String(error)));
}

function abortWritable(target: NodeJS.WritableStream, error: unknown) {
  const abort = (target as NodeJS.WritableStream & { abort?: (error?: Error) => void }).abort;
  if (typeof abort === "function") abort.call(target, error instanceof Error ? error : new Error(String(error)));
}

async function inspectArchive(recipe: ArchiveInstallRecipe, artifact: string) {
  if (recipe.format === "tar.gz") {
    try {
      await inspectTarGzArtifact(artifact, { timeoutMs: 60_000 });
    } catch (error) {
      throw appArchiveError(error);
    }
    return;
  }
  const validate = createArchiveValidator();
  const parser = listTarForXz({ strict: true, maxMetaEntrySize: 1024 * 1024, filter: (_entryPath, entry) => validate(entry as ReadEntry) });
  await pipeArchive(recipe, artifact, parser, 60_000);
}

async function extractArchive(recipe: ArchiveInstallRecipe, artifact: string, destination: string) {
  if (recipe.format === "tar.gz") {
    try {
      await extractTarGzArtifact(artifact, destination, { timeoutMs: 5 * 60_000 });
    } catch (error) {
      throw appArchiveError(error);
    }
    return;
  }
  const validate = createArchiveValidator();
  const unpack = extractTar({
    cwd: destination,
    strict: true,
    preservePaths: false,
    preserveOwner: false,
    chmod: false,
    maxDepth: 100,
    unlink: true,
    maxMetaEntrySize: 1024 * 1024,
    filter: (_entryPath, entry) => validate(entry as ReadEntry),
  });
  await pipeArchive(recipe, artifact, unpack, 5 * 60_000);
}

type StagedArchive = { installRoot: string; extracted: string; staging: string; files: string[] };

async function stageArchive(recipe: ArchiveInstallRecipe, context: AppRecipeExecutionContext, options: Required<Pick<AppRecipeExecutorOptions, "commandRunner" | "fetcher">> & AppRecipeExecutorOptions): Promise<StagedArchive> {
  const installRoot = controlledPath(options.installBaseDir, recipe.installRoot);
  fs.mkdirSync(path.dirname(installRoot), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(installRoot), `.install-${context.appId}-`));
  const artifact = path.join(staging, `artifact.${recipe.format.replace(".", "-")}`);
  const extracted = path.join(staging, "root");
  try {
    context.onPhase?.("download");
    await downloadArtifact(recipe.url, artifact, { sha256: recipe.sha256 }, options.fetcher, context.onPhase, {
      totalMs: options.downloadTimeoutMs ?? DOWNLOAD_TOTAL_TIMEOUT_MS,
      idleMs: options.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS,
    });
    context.onPhase?.("inspect");
    try {
      await inspectArchive(recipe, artifact);
    } catch (error) {
      if (error instanceof AppRecipeExecutionError) throw error;
      throw new AppRecipeExecutionError("archive_inspection_failed", error instanceof Error ? error.message : "Artifact could not be inspected.");
    }
    fs.mkdirSync(extracted, { recursive: true });
    context.onPhase?.("extract");
    try {
      await extractArchive(recipe, artifact, extracted);
    } catch (error) {
      if (error instanceof AppRecipeExecutionError) throw error;
      throw new AppRecipeExecutionError("archive_extraction_failed", error instanceof Error ? error.message : "Artifact could not be extracted.");
    }
    return { installRoot, extracted, staging, files: walkOwnedFiles(extracted) };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

async function installArchive(recipe: ArchiveInstallRecipe, context: AppRecipeExecutionContext, options: Required<Pick<AppRecipeExecutorOptions, "commandRunner" | "fetcher">> & AppRecipeExecutorOptions) {
  const installRoot = controlledPath(options.installBaseDir, recipe.installRoot);
  if (fs.existsSync(manifestPath(options.stateDir,context.appId))) throw new AppRecipeExecutionError("install_target_exists", "The managed install target already exists.");
  const staged = await stageArchive(recipe, context, options);
  const ownershipManifest = manifestPath(options.stateDir, context.appId);
  try {
    let candidate=staged.extracted;
    if(fs.existsSync(installRoot)) {
      const current=walkOwnedFiles(installRoot);
      if(staged.files.some(file=>current.includes(file)))throw new AppRecipeExecutionError("archive_unowned_conflict","An artifact would replace an unowned file.");
      candidate=path.join(staged.staging,"candidate");fs.cpSync(installRoot,candidate,{recursive:true});fs.cpSync(staged.extracted,candidate,{recursive:true});
    }
    commitArchiveTransaction({ root:installRoot, staging:staged.staging, candidate, manifestFile:ownershipManifest, manifest:{ schemaVersion:1, appId:context.appId, installRoot, files:staged.files } },options.installBaseDir);
  } finally {
    if (!fs.existsSync(`${ownershipManifest}.transaction`)) fs.rmSync(staged.staging, { recursive: true, force: true });
  }
}

function readArchiveManifest(recipe: Pick<ArchiveInstallRecipe,"installRoot">, context: AppRecipeExecutionContext, options: AppRecipeExecutorOptions) {
  const installRoot = controlledPath(options.installBaseDir, recipe.installRoot);
  const filePath = manifestPath(options.stateDir, context.appId);
  if (!fs.existsSync(filePath)) throw new AppRecipeExecutionError("ownership_manifest_missing", "The archive ownership manifest is missing.");
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { installRoot?: unknown; files?: unknown };
  if (raw.installRoot !== installRoot || !Array.isArray(raw.files)) throw new AppRecipeExecutionError("ownership_manifest_invalid", "The archive ownership manifest is invalid.");
  return { installRoot, filePath, files: raw.files.map((item) => String(item)) };
}

function removeOwnedArchiveFiles(installRoot: string, ownedFiles: string[]) {
  const files = validateArchiveEntries(ownedFiles.map((item) => ({ path: item, type: "file" as const })));
  for (const relative of files) {
    const owned = path.resolve(installRoot, relative);
    if (!owned.startsWith(`${installRoot}${path.sep}`)) throw new AppRecipeExecutionError("ownership_manifest_invalid", "An owned path escapes the managed install root.");
    try { fs.unlinkSync(owned); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  const directories = new Set(files.map((item) => path.dirname(path.join(installRoot, item))));
  for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
    try { fs.rmdirSync(directory); } catch (error) { if (!["ENOENT", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code || "")) throw error; }
  }
}

async function updateArchive(recipe: ArchiveInstallRecipe, context: AppRecipeExecutionContext, options: Required<Pick<AppRecipeExecutorOptions, "commandRunner" | "fetcher">> & AppRecipeExecutorOptions) {
  const manifest = readArchiveManifest(recipe, context, options);
  if (!fs.existsSync(manifest.installRoot)) throw new AppRecipeExecutionError("ownership_manifest_invalid", "The managed install target does not exist.");
  const staged = await stageArchive(recipe, context, options);
  try {
    // Preserve unowned files in the complete candidate; never mutate the live
    // tree before all copies and validation have succeeded.
    const candidate = path.join(staged.staging,"candidate");
    const current = walkOwnedFiles(manifest.installRoot);
    const owned = new Set(manifest.files);
    for (const file of staged.files) if (current.includes(file) && !owned.has(file)) throw new AppRecipeExecutionError("archive_unowned_conflict","An artifact would replace an unowned file.");
    fs.cpSync(manifest.installRoot,candidate,{recursive:true});
    removeOwnedArchiveFiles(candidate,manifest.files);
    fs.cpSync(staged.extracted,candidate,{recursive:true,force:true});
    commitArchiveTransaction({ root:manifest.installRoot, staging:staged.staging, candidate, manifestFile:manifest.filePath, manifest:{ schemaVersion:1, appId:context.appId, installRoot:manifest.installRoot, files:staged.files } },options.installBaseDir);
  } finally {
    if (!fs.existsSync(`${manifest.filePath}.transaction`)) fs.rmSync(staged.staging, { recursive: true, force: true });
  }
}

function uninstallArchive(recipe: Pick<ArchiveInstallRecipe,"installRoot">, context: AppRecipeExecutionContext, options: AppRecipeExecutorOptions) {
  const manifest = readArchiveManifest(recipe, context, options);
  const { installRoot: expectedRoot, filePath, files } = manifest;
  walkOwnedFiles(expectedRoot); // Reject links before copying or changing anything.
  const staging=fs.mkdtempSync(path.join(path.dirname(expectedRoot),".install-uninstall-"));
  try {
    const candidate=path.join(staging,"candidate");fs.cpSync(expectedRoot,candidate,{recursive:true});
    removeOwnedArchiveFiles(candidate,files);
    commitArchiveTransaction({root:expectedRoot,staging,candidate,manifestFile:filePath,manifest:null},options.installBaseDir);
  } finally {if(!fs.existsSync(`${filePath}.transaction`))fs.rmSync(staging,{recursive:true,force:true});}
  try {fs.rmdirSync(expectedRoot);}catch(error){if(!["ENOENT","ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code||""))throw error;}
}

function managedNodePackageRoot(installBaseDir: string, appId: string) {
  return path.join(installBaseDir, MANAGED_NODE_PACKAGE_DIR, appId);
}

function directoryOptions(context: AppRecipeExecutionContext) {
  return { log: (message: string) => context.onOutput?.("stderr", `${message}\n`) };
}

async function prepareStagingParent(target: string, context: AppRecipeExecutionContext) {
  const parent = path.join(path.dirname(target), ".staging");
  await fs.promises.mkdir(parent, { recursive: true, mode: 0o700 });
  if (!(await fs.promises.lstat(parent)).isDirectory()) throw new Error(`Invalid staging directory: ${parent}`);
  const prefix = `${context.appId}-`;
  const cutoff = Date.now() - 24 * 60 * 60_000;
  const options = directoryOptions(context);
  try {
    for (const entry of await fs.promises.readdir(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(entry.name.slice(prefix.length))) continue;
      const directory = path.join(parent, entry.name);
      const stat = await fs.promises.lstat(directory);
      if (stat.isDirectory() && stat.mtimeMs < cutoff) await cleanupDirectory(directory, options);
    }
  } catch (error) {
    options.log(`[cleanup] Warning: could not inspect ${parent}: ${error}`);
  }
  return parent;
}

async function createStaging(parent: string, appId: string) {
  const staging = path.join(parent, `${appId}-${crypto.randomUUID()}`);
  await fs.promises.mkdir(staging, { mode: 0o700 });
  return staging;
}

function verifyManagedNodePackage(staging: string, recipe: NodePackageInstallRecipe, appId: string) {
  const command = path.join(staging, "node_modules", ".bin", recipe.binName ?? appId);
  const resolved = resolveExecutable(command);
  if (!resolved || !pathInsideRoot(fs.realpathSync(resolved.executable), fs.realpathSync(staging))) {
    throw new AppRecipeExecutionError("postcondition_failed", "The staged package has no executable managed launcher inside its install root.");
  }
  for (const packageName of recipe.packages) {
    const packageRoot = path.join(staging, "node_modules", ...packageName.split("/"));
    let manifest: { bin?: string | Record<string, string> };
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
    } catch {
      throw new AppRecipeExecutionError("postcondition_failed", `Installed package ${packageName} has no readable package manifest.`);
    }
    const bins = typeof manifest.bin === "string"
      ? [manifest.bin]
      : Object.values(manifest.bin || {});
    if (!bins.length || bins.some((value) => !path.isAbsolute(path.resolve(packageRoot, value)) || !pathInsideRoot(path.resolve(packageRoot, value), packageRoot) || !fs.existsSync(path.resolve(packageRoot, value)))) {
      throw new AppRecipeExecutionError("postcondition_failed", `Installed package ${packageName} has no usable executable.`);
    }
  }
}

function pathInsideRoot(candidate: string, root: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function writeManagedNodePackageManifest(staging: string, appId: string, recipe: NodePackageInstallRecipe, pinned?: boolean) {
  fs.writeFileSync(path.join(staging, "managed-app.json"), `${JSON.stringify({
    ...(pinned ? { pinned } : {}),
    appId,
    packages: Object.fromEntries(recipe.packages.map((packageName) => [packageName, recipe.version])),
    source: "npm",
    installedAt: new Date().toISOString(),
  }, null, 2)}\n`, { mode: 0o600 });
}

function npmTarballUrl(registry: string | undefined, packageName: string, packageVersion: string) {
  const base = (registry || process.env.npm_config_registry || process.env.NPM_CONFIG_REGISTRY || "https://registry.npmjs.org").replace(/\/+$/, "");
  if (!base.startsWith("https://")) throw new AppRecipeExecutionError("invalid_builtin_recipe", "The npm registry must use HTTPS.");
  const leaf = packageName.split("/").at(-1);
  if (!leaf) throw new AppRecipeExecutionError("invalid_builtin_recipe", "The native package name is invalid.");
  return `${base}/${packageName}/-/${leaf}-${packageVersion}.tgz`;
}

function normalizedNpmRegistry(value: string | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) return undefined;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

function npmRegistryCandidates(primary: string | undefined, env: NodeJS.ProcessEnv) {
  const preferred = normalizedNpmRegistry(primary)
    || normalizedNpmRegistry(env.npm_config_registry)
    || normalizedNpmRegistry(env.NPM_CONFIG_REGISTRY);
  const candidates: string[] = [];
  for (const value of [preferred, ...DEFAULT_NPM_REGISTRIES]) {
    if (value && !candidates.includes(value)) candidates.push(value);
  }
  return candidates;
}

async function probeNpmPackageUrl(url: string, fetcher: typeof fetch) {
  let response: Response;
  try {
    response = await fetchHttpsArtifactResponse({
      url,
      fetcher,
      init: {
        method: "GET",
        headers: { range: "bytes=0-0" },
        signal: AbortSignal.timeout(NPM_REGISTRY_PROBE_TIMEOUT_MS),
      },
    });
  } catch (error) {
    throw appArchiveError(error);
  }
  try {
    if (!response.ok) throw new AppRecipeExecutionError("npm_registry_unavailable", `HTTP ${response.status}`, true);
  } finally {
    await response.body?.cancel().catch(() => undefined);
  }
}

async function selectNpmPackageSource(
  recipe: NativePackageInstallRecipe,
  registry: string | undefined,
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch,
  context: AppRecipeExecutionContext,
) {
  if (recipe.tarballUrl) {
    const tarballUrl = canonicalHttpsArtifactUrl(recipe.tarballUrl);
    if (!tarballUrl) throw new AppRecipeExecutionError("invalid_builtin_recipe", "The native package tarball URL must be canonical HTTPS without credentials, query strings, or fragments.");
    return tarballUrl.toString();
  }
  const candidates = npmRegistryCandidates(registry, env);
  if (!candidates.length) throw new AppRecipeExecutionError("invalid_builtin_recipe", "The npm registry must be a valid HTTPS URL.");
  const failures: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const url = npmTarballUrl(candidate, recipe.package, recipe.packageVersion);
    try {
      await probeNpmPackageUrl(url, fetcher);
      context.onOutput?.("stdout", `${index > 0 ? "Using fallback npm source" : "Using npm source"} ${candidate}\n`);
      return url;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${candidate}: ${message}`);
      context.onOutput?.("stderr", `npm source ${candidate} unavailable: ${message}\n`);
    }
  }
  throw new AppRecipeExecutionError(
    "npm_registry_unavailable",
    `No npm source responded within ${NPM_REGISTRY_PROBE_TIMEOUT_MS}ms: ${failures.join("; ")}`,
    true,
  );
}

function npmPackageVersionUrl(registry: string, packageName: string, packageVersion: string) {
  const base = normalizedNpmRegistry(registry);
  if (!base) throw new AppRecipeExecutionError("invalid_builtin_recipe", "The npm registry must use HTTPS.");
  return `${base}/${packageName}/${packageVersion}`;
}

/**
 * Managed Node packages need the whole dependency tree, so npm must run once
 * per source. Keep the configured source first, let npm use its own
 * configuration when nothing is configured, then fall back to the public
 * mirrors that the native package installer already trusts.
 */
function nodePackageRegistryAttempts(primary: string | undefined, env: NodeJS.ProcessEnv): Array<string | undefined> {
  const preferred = normalizedNpmRegistry(primary)
    || normalizedNpmRegistry(env.npm_config_registry)
    || normalizedNpmRegistry(env.NPM_CONFIG_REGISTRY);
  const attempts: Array<string | undefined> = [preferred];
  for (const value of DEFAULT_NPM_REGISTRIES) {
    if (!attempts.includes(value)) attempts.push(value);
  }
  return attempts;
}

async function probeNpmPackageVersion(registry: string, packages: string[], packageVersion: string, fetcher: typeof fetch) {
  for (const packageName of packages) {
    await probeNpmPackageUrl(npmPackageVersionUrl(registry, packageName, packageVersion), fetcher);
  }
}

function npmFailureIsRetryable(result: AppRecipeCommandResult) {
  if (result.exitCode === 0) return false;
  const code = /(?:^|\n)npm (?:ERR!|error) code (\S+)/.exec(result.stderr)?.[1];
  if (code && RETRYABLE_NPM_ERROR_CODES.has(code)) return true;
  return /(?:network request to|network timeout|socket hang up|getaddrinfo|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH|ETIMEDOUT)/i.test(result.stderr);
}

function validateNativeRecipe(recipe: NativePackageInstallRecipe) {
  if (!NODE_PACKAGE_NAME.test(recipe.package) || !NODE_PACKAGE_VERSION.test(recipe.packageVersion) || !NODE_PACKAGE_VERSION.test(recipe.version)) {
    throw new AppRecipeExecutionError("invalid_builtin_recipe", "The native package recipe contains an invalid package or version.");
  }
  if (!validNativePackageIntegrity(recipe.integrity)) throw new AppRecipeExecutionError("invalid_builtin_recipe", "The native package recipe contains an invalid integrity value.");
  const launchPath = safeRelativeArchivePath(recipe.launchPath);
  if (!launchPath || launchPath !== recipe.launchPath.replaceAll("\\", "/")) {
    throw new AppRecipeExecutionError("invalid_builtin_recipe", "The native package launcher path must be a safe relative path.");
  }
}

function createNpmPackageValidator() {
  return createSharedArchiveValidator({ rootDirectory: "package" });
}

async function inspectNpmPackage(artifact: string) {
  try {
    await inspectTarGzArtifact(artifact, { rootDirectory: "package", timeoutMs: 60_000 });
  } catch (error) {
    throw appArchiveError(error);
  }
}

async function extractNpmPackage(artifact: string, destination: string) {
  try {
    await extractTarGzArtifact(artifact, destination, { rootDirectory: "package", timeoutMs: 5 * 60_000 });
  } catch (error) {
    throw appArchiveError(error);
  }
}

function nativePackageRoot(installBaseDir: string, appId: string) {
  return managedNativeAppRoot(installBaseDir, appId);
}

function verifyNativePackage(staging: string, recipe: NativePackageInstallRecipe) {
  const candidate = path.resolve(staging, recipe.launchPath);
  let file: fs.Stats | undefined;
  try { file = fs.lstatSync(candidate); } catch { file = undefined; }
  const root = fs.realpathSync(staging);
  const realCandidate = file?.isFile() ? fs.realpathSync(candidate) : undefined;
  if (!file?.isFile() || !realCandidate || !pathInsideRoot(realCandidate, root)) {
    throw new AppRecipeExecutionError("postcondition_failed", "The native package has no usable launcher inside its install root.");
  }
  if (process.platform !== "win32") fs.chmodSync(candidate, 0o755);
  return candidate;
}

function writeNativePackageManifest(staging: string, installRoot: string, appId: string, recipe: NativePackageInstallRecipe, files: string[], pinned?: boolean) {
  const manifest: NativeAppManifest = {
    ...(pinned ? { pinned } : {}),
    schemaVersion: 1,
    appId,
    version: recipe.version,
    package: recipe.package,
    packageVersion: recipe.packageVersion,
    integrity: recipe.integrity,
    installRoot,
    launchPath: recipe.launchPath,
    files,
  };
  fs.writeFileSync(path.join(staging, "managed-app.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
}

async function executeNativePackage(
  operation: AppManagementOperation,
  recipe: NativePackageInstallRecipe,
  context: AppRecipeExecutionContext,
  options: Required<Pick<AppRecipeExecutorOptions, "commandRunner" | "fetcher">> & AppRecipeExecutorOptions,
  registry: string | undefined,
) {
  validateNativeRecipe(recipe);
  const target = nativePackageRoot(options.installBaseDir, context.appId);
  context.onPhase?.(operation === "install" ? "install-native-package" : operation === "update" ? "update-native-package" : "uninstall-native-package");
  if (operation === "uninstall") {
    const manifest = readNativeAppManifest(options.installBaseDir, context.appId);
    if (!manifest || manifest.appId !== context.appId || path.resolve(manifest.installRoot) !== path.resolve(target)) {
      throw new AppRecipeExecutionError("ownership_manifest_missing", "The native package ownership manifest is missing or invalid.");
    }
    fs.rmSync(target, { recursive: true, force: true });
    return { log: "" };
  }
  const parent = await prepareStagingParent(target, context);
  const staging = await createStaging(parent, context.appId);
  const artifact = path.join(staging, "artifact.tgz");
  const extracted = path.join(staging, "root");
  try {
    context.onPhase?.("download");
    const artifactUrl = await selectNpmPackageSource(recipe, registry, options.env || process.env, options.fetcher, context);
    await downloadArtifact(artifactUrl, artifact, { integrity: recipe.integrity }, options.fetcher, context.onPhase, {
      totalMs: options.downloadTimeoutMs ?? DOWNLOAD_TOTAL_TIMEOUT_MS,
      idleMs: options.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS,
    });
    context.onPhase?.("inspect");
    await inspectNpmPackage(artifact);
    fs.mkdirSync(extracted, { recursive: true });
    context.onPhase?.("extract");
    await extractNpmPackage(artifact, extracted);
    const launcher = verifyNativePackage(extracted, recipe);
    context.onPhase?.("verify");
    const verifyCommand = {
      executable: launcher,
      args: ["--version"],
      env: options.env || process.env,
      timeoutMs: 15_000,
    };
    context.onCommand?.({ executable: verifyCommand.executable, args: [...verifyCommand.args] });
    const verify = await options.commandRunner(verifyCommand, { onOutput: context.onOutput });
    if (verify.exitCode !== 0) throw new AppRecipeExecutionError("postcondition_failed", bounded(verify.stderr) || "The native package launcher failed its version check.");
    const files = [...new Set([...walkOwnedFiles(extracted), "managed-app.json"])];
    writeNativePackageManifest(extracted, target, context.appId, recipe, files, context.pinned);
    await replaceDirectoryAtomically(target, extracted, directoryOptions(context));
    return { log: bounded(verify.stdout || verify.stderr) };
  } finally {
    await cleanupDirectory(staging, directoryOptions(context));
  }
}

export function createAppRecipeExecutor(options: AppRecipeExecutorOptions) {
  const resolved = {
    ...options,
    env: options.env || process.env,
    commandRunner: options.commandRunner || runAppRecipeCommand,
    fetcher: options.fetcher || fetch,
  };
  return async (operation: AppManagementOperation, recipe: InstallRecipe, context: AppRecipeExecutionContext, frozenPolicy?: AppInstallExecutionPolicy) => {
    const sourcePolicy = frozenPolicy ?? resolved.installEnvironment?.createExecutionPolicy();
    const npmCacheDir = path.join(resolved.stateDir, "npm-cache");
    const sourceError = (error: unknown) => new AppRecipeExecutionError(
      error && typeof error === "object" && "code" in error ? String(error.code) : "install_environment_failed",
      error instanceof Error ? error.message : String(error),
      false,
    );
    const runCommand = (command: AppRecipeCommand) => {
      context.onCommand?.({ executable: command.executable, args: [...command.args] });
      return resolved.commandRunner(command, { onOutput: context.onOutput });
    };
    if (recipe.type === "archive-ownership") {
      if(operation!=="uninstall")throw new AppRecipeExecutionError("invalid_builtin_recipe","Ownership layouts only support removal.");
      context.onPhase?.("uninstall-archive");uninstallArchive(recipe,context,resolved);return {log:""};
    }
    if (recipe.type === "bundled") throw new AppRecipeExecutionError("bundled_app", "Bundled apps do not support managed installation, update, or removal.");
    if (recipe.type === "system-package") {
      context.onPhase?.(operation === "install" ? "install-package" : operation === "update" ? "update-package" : "uninstall-package");
      let aptOptions: string[] = [];
      if (recipe.installer === "apt" && sourcePolicy) {
        try {
          aptOptions = sourcePolicy.aptSourceConfiguration()?.options || [];
        } catch (error) {
          throw sourceError(error);
        }
      }
      const command = packageCommand(recipe, operation, context.capabilities, resolved.env, aptOptions);
      if (operation !== "uninstall" && recipe.installer === "apt") {
        const refresh = await runCommand(aptRefreshCommand(context.capabilities, recipe, aptOptions));
        if (refresh.exitCode !== 0) throw new AppRecipeExecutionError("package_manager_failed", bounded(refresh.stderr) || "The apt package index could not be refreshed.", true);
      }
      const result = await runCommand(command);
      if (result.exitCode !== 0) throw new AppRecipeExecutionError("package_manager_failed", bounded(result.stderr) || "The system package manager failed.", true);
      return { log: bounded(result.stdout || result.stderr) };
    }
    if (recipe.type === "node-package") {
      context.onPhase?.(operation === "install" ? "install-node-package" : operation === "update" ? "update-node-package" : "uninstall-node-package");
      if (sourcePolicy && (operation !== "uninstall" || !recipe.managed)) {
        try {
          await sourcePolicy.prepareNodeRuntime();
        } catch (error) {
          throw sourceError(error);
        }
      }
      if (recipe.managed) {
        if (!recipe.version) throw new AppRecipeExecutionError("invalid_builtin_recipe", "A managed Node package recipe requires an exact version.");
        const target = managedNodePackageRoot(resolved.installBaseDir, context.appId);
        if (operation === "uninstall") {
          fs.rmSync(target, { recursive: true, force: true });
          return { log: "" };
        }
        const parent = await prepareStagingParent(target, context);
        const attempts = nodePackageRegistryAttempts(sourcePolicy?.npmRegistry, resolved.env);
        const failures: string[] = [];
        let fallback = false;
        for (const [index, registry] of attempts.entries()) {
          const workspace = await createStaging(parent, context.appId);
          const staging = path.join(workspace, "root");
          try {
            if (registry) {
              try {
                await probeNpmPackageVersion(registry, recipe.packages, recipe.version, resolved.fetcher);
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                failures.push(`${registry}: ${message}`);
                context.onOutput?.("stderr", `npm source ${registry} unavailable: ${message}\n`);
                fallback = true;
                continue;
              }
              context.onOutput?.("stdout", `${fallback ? "Using fallback npm source" : "Using npm source"} ${registry}\n`);
            }
            await fs.promises.mkdir(staging, { mode: 0o700 });
            const command = nodePackageCommand(recipe, operation, context.capabilities, resolved.env, staging, sourcePolicy, npmCacheDir, registry);
            const result = await runCommand(command);
            if (result.exitCode !== 0) {
              if (index < attempts.length - 1 && npmFailureIsRetryable(result)) {
                failures.push(`${registry ?? "npm configuration"}: ${bounded(result.stderr)}`);
                context.onOutput?.("stderr", `npm source ${registry ?? "npm configuration"} failed: ${bounded(result.stderr)}\n`);
                fallback = true;
                continue;
              }
              throw new AppRecipeExecutionError("package_manager_failed", bounded(result.stderr) || "The Node package manager failed.", true);
            }
            verifyManagedNodePackage(staging, recipe, context.appId);
            writeManagedNodePackageManifest(staging, context.appId, recipe, context.pinned);
            await replaceDirectoryAtomically(target, staging, directoryOptions(context));
            return { log: bounded(result.stdout || result.stderr) };
          } finally {
            await cleanupDirectory(workspace, directoryOptions(context));
          }
        }
        throw new AppRecipeExecutionError(
          "npm_registry_unavailable",
          `No npm source responded for ${recipe.packages.join(", ")}@${recipe.version}: ${failures.join("; ")}`,
          true,
        );
      }
      const command = nodePackageCommand(recipe, operation, context.capabilities, resolved.env, undefined, sourcePolicy, npmCacheDir);
      let result = await runCommand(command);
      const retirementDirectory = result.exitCode === 0 ? undefined : npmRetirementDirectory(result.stderr, recipe);
      if (retirementDirectory) {
        context.onPhase?.("cleanup-node-package");
        const cleanup = await runCommand(npmRetirementCleanupCommand(command, retirementDirectory, context.capabilities));
        if (cleanup.exitCode !== 0) throw new AppRecipeExecutionError("package_cleanup_failed", bounded(cleanup.stderr) || "The stale Node package directory could not be removed.", true);
        result = await runCommand(command);
      }
      if (result.exitCode !== 0) throw new AppRecipeExecutionError("package_manager_failed", bounded(result.stderr) || "The Node package manager failed.", true);
      return { log: bounded(result.stdout || result.stderr) };
    }
    if (recipe.type === "native-package") {
      return executeNativePackage(operation, recipe, context, resolved, sourcePolicy?.npmRegistry);
    }
    if (recipe.type === "registry-native-package") {
      if (operation !== "uninstall") {
        throw new AppRecipeExecutionError("invalid_builtin_recipe", "A registry native package must be resolved to an exact version before installation or update.");
      }
      const target = nativePackageRoot(resolved.installBaseDir, context.appId);
      const manifest = readNativeAppManifest(resolved.installBaseDir, context.appId);
      if (!manifest || manifest.appId !== context.appId || path.resolve(manifest.installRoot) !== path.resolve(target) || manifest.launchPath !== recipe.launchPath) {
        throw new AppRecipeExecutionError("ownership_manifest_missing", "The native package ownership manifest is missing or invalid.");
      }
      context.onPhase?.("uninstall-native-package");
      fs.rmSync(target, { recursive: true, force: true });
      return { log: "" };
    }
    if (operation === "uninstall") uninstallArchive(recipe, context, resolved);
    else if (operation === "update") await updateArchive(recipe, context, resolved);
    else await installArchive(recipe, context, resolved);
    return { log: "" };
  };
}
