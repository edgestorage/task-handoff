import {
  NodeRolloutSummarySchema,
  NodeUpdateImpactSchema,
  RuntimeArtifactIdentitySchema,
  RuntimeConvergenceErrorSchema,
  UpdateCheckResultSchema,
  UpdateJobSchema,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateJob,
} from "@task-handoff/protocol/control-plane";
import semver from "semver";
import fs from "node:fs";
import path from "node:path";
import type { CommandRunner } from "@task-handoff/runtime-shared/process/command-runner";
import type { NodeAgentStorePaths } from "./persistence/paths.ts";
import { createId, JsonCollection } from "@task-handoff/runtime-shared/persistence/store";
import { globalPrefixFromModulePath } from "@task-handoff/core/core/server-update-installation";
import { nowIso as now } from "@task-handoff/core/core/time";

export function isNewerVersion(current: string | undefined, available: string) {
  if (!current) return true;
  const currentVersion = semver.valid(current);
  const availableVersion = semver.valid(available);
  if (!currentVersion || !availableVersion) return current !== available;
  return semver.gt(availableVersion, currentVersion);
}

async function npmVersion(runCommand: CommandRunner, command: string, packageName: string, channel: UpdateChannel) {
  const registryTag = registryTagForChannel(channel);
  const result = await runCommand(command, ["view", `${packageName}@${registryTag}`, "version", "--json"]).catch((error: unknown) => {
    if (isNpmNotFoundError(error)) return undefined;
    throw error;
  });
  if (!result) return undefined;
  const parsed = JSON.parse(result.stdout);
  if (typeof parsed !== "string") throw new Error(`npm did not resolve ${packageName}@${registryTag} to one version.`);
  return parsed;
}

async function npmIntegrity(runCommand: CommandRunner, packageName: string, version: string) {
  const result = await runCommand(npmCommand(), ["view", `${packageName}@${version}`, "dist.integrity", "--json"]);
  const parsed = JSON.parse(result.stdout);
  if (typeof parsed !== "string" || !/^sha(?:256|384|512)-[A-Za-z0-9+/=]+$/.test(parsed)) {
    throw Object.assign(new Error(`npm did not return immutable integrity metadata for ${packageName}@${version}.`), {
      statusCode: 502,
      code: "NODE_UPDATE_PREFLIGHT_FAILED",
      retryable: true,
    });
  }
  return parsed;
}

export function npmCommand() {
  return process.env.TASK_HANDOFF_NPM_COMMAND || "npm";
}

export type NodeUpdatePackageName = "@task-handoff/node-agent" | "@task-handoff/server";
const CONTROLLED_INSTANCE_PACKAGE = "@task-handoff/controlled-instance";

function installedPackageManifest(globalRoot: string, packageName: NodeUpdatePackageName | typeof CONTROLLED_INSTANCE_PACKAGE) {
  const manifestPath = path.join(globalRoot, ...packageName.split("/"), "package.json");
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { name?: unknown; version?: unknown };
    if (manifest.name !== packageName || typeof manifest.version !== "string" || !manifest.version.trim()) {
      throw new Error(`Installed package manifest is invalid: ${manifestPath}`);
    }
    return { name: packageName, version: manifest.version.trim() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export type NodeUpdatePackageSelection = {
  packageName: NodeUpdatePackageName;
  currentVersion?: string;
  relatedCurrentVersions: string[];
  installPrefix: string;
};

function activeUpdatePackage(moduleDir: string): NodeUpdatePackageSelection | undefined {
  const installPrefix = globalPrefixFromModulePath(moduleDir);
  if (!installPrefix) return undefined;
  let current = path.resolve(moduleDir);
  let nodeAgentVersion: string | undefined;
  while (current !== path.dirname(current)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(current, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
      if (manifest.name === "@task-handoff/node-agent" && typeof manifest.version === "string" && manifest.version.trim()) {
        nodeAgentVersion = manifest.version.trim();
      }
      if (manifest.name === "@task-handoff/server" && typeof manifest.version === "string" && manifest.version.trim()) {
        return {
          packageName: "@task-handoff/server",
          currentVersion: manifest.version.trim(),
          relatedCurrentVersions: nodeAgentVersion ? [nodeAgentVersion] : [],
          installPrefix,
        };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    current = path.dirname(current);
  }
  return nodeAgentVersion
    ? {
        packageName: "@task-handoff/node-agent",
        currentVersion: nodeAgentVersion,
        relatedCurrentVersions: relatedControlledInstanceVersions(globalModuleRootFromModulePath(moduleDir)),
        installPrefix,
      }
    : undefined;
}

function globalModuleRootFromModulePath(modulePath: string) {
  let current = path.resolve(modulePath);
  while (current !== path.dirname(current)) {
    if (path.basename(current) === "node_modules") return current;
    current = path.dirname(current);
  }
  return undefined;
}

function relatedControlledInstanceVersions(globalRoot?: string) {
  if (!globalRoot) return [];
  // Standalone Node Agent and controlled-instance are one internal release
  // domain, so either package being stale makes the node update actionable.
  const controlledInstance = installedPackageManifest(globalRoot, CONTROLLED_INSTANCE_PACKAGE);
  return controlledInstance ? [controlledInstance.version] : [];
}

export async function resolveNodeUpdatePackage(runCommand: CommandRunner, moduleDir?: string): Promise<NodeUpdatePackageSelection> {
  // Compatibility for v0.0.18: legacy service units may execute a package from
  // /usr/local while the ambient npm global prefix points somewhere else.
  // The running package is authoritative for both update selection and version.
  const active = moduleDir ? activeUpdatePackage(moduleDir) : undefined;
  if (active) return active;
  const rootResult = await runCommand(npmCommand(), ["root", "--global"]);
  const globalRoot = rootResult.stdout.trim();
  if (!globalRoot) throw new Error("npm did not return its global module root.");
  const prefixResult = await runCommand(npmCommand(), ["prefix", "--global"]);
  const installPrefix = prefixResult.stdout.trim();
  if (!path.isAbsolute(installPrefix)) throw new Error(`npm did not return an absolute global prefix: ${installPrefix || "empty"}`);
  const server = installedPackageManifest(globalRoot, "@task-handoff/server");
  const nodeAgent = installedPackageManifest(globalRoot, "@task-handoff/node-agent");
  if (server) {
    return {
      packageName: "@task-handoff/server",
      currentVersion: server.version,
      relatedCurrentVersions: nodeAgent ? [nodeAgent.version] : [],
      installPrefix,
    };
  }
  return {
    packageName: "@task-handoff/node-agent",
    currentVersion: nodeAgent?.version,
    relatedCurrentVersions: relatedControlledInstanceVersions(globalRoot),
    installPrefix,
  };
}

export function resolveNodeAgentUpdateWorker(moduleDir: string, exists: (candidate: string) => boolean = fs.existsSync) {
  const packagedCandidates = [
    // Runtime releases bundle the node agent into <package>/dist/cli.js.
    path.resolve(moduleDir, "..", "bin", "task-handoff-node-update-worker"),
    // A package may expose bin/ while its TypeScript source is loaded directly.
    path.resolve(moduleDir, "..", "..", "bin", "task-handoff-node-update-worker"),
  ];
  const packagedWorker = packagedCandidates.find(exists);
  const sourceWorker = path.resolve(moduleDir, "..", "..", "..", "scripts", "node-update-worker.cts");
  if (packagedWorker) return { worker: packagedWorker, packaged: true, expectedWorker: packagedCandidates[0] };
  if (exists(sourceWorker)) return { worker: sourceWorker, packaged: false, expectedWorker: packagedCandidates[0] };
  return { worker: undefined, packaged: false, expectedWorker: packagedCandidates[0] };
}

function isNpmNotFoundError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const record = error as { message?: unknown; details?: { stdout?: unknown; stderr?: unknown } };
  const output = [record.message, record.details?.stdout, record.details?.stderr]
    .filter((value): value is string => typeof value === "string")
    .join("\n");
  return /\bE404\b/i.test(output);
}

function unavailableNpmRelease(input: {
  channel: UpdateChannel;
  currentVersion?: string;
  impact?: UpdateCheckResult["impact"];
  checkedAt: string;
}) {
  return UpdateCheckResultSchema.parse({
    source: "npm",
    channel: input.channel,
    currentVersion: input.currentVersion,
    availableVersion: input.currentVersion || "unavailable",
    impact: input.impact || emptyUpdateImpact(),
    updateAvailable: false,
    reason: `No ${input.channel} release is currently published.`,
    checkedAt: input.checkedAt,
  });
}

export function registryTagForChannel(channel: UpdateChannel) {
  return channel === "stable" ? "latest" : channel;
}

export class NpmUpdateReleaseSource {
  private readonly pendingVersions = new Map<string, Promise<{ version: string | undefined; checkedAt: string }>>();
  private readonly runCommand: CommandRunner;

  constructor(runCommand: CommandRunner) {
    this.runCommand = runCommand;
  }

  version(packageName: NodeUpdatePackageName, channel: UpdateChannel) {
    const command = npmCommand();
    const key = JSON.stringify([command, packageName, registryTagForChannel(channel)]);
    const pending = this.pendingVersions.get(key);
    if (pending) return pending;
    const lookup = npmVersion(this.runCommand, command, packageName, channel)
      .then((version) => ({ version, checkedAt: now() }))
      .finally(() => this.pendingVersions.delete(key));
    this.pendingVersions.set(key, lookup);
    return lookup;
  }
}

type NodeUpdateLookup = {
  channel: UpdateChannel;
  currentVersion?: string;
  packageName?: NodeUpdatePackageName;
  relatedCurrentVersions?: string[];
  impact?: UpdateCheckResult["impact"];
  runtimeArtifacts?: UpdateCheckResult["runtimeArtifacts"];
};

export async function discoverNodeAgentUpdate(input: NodeUpdateLookup, source: NpmUpdateReleaseSource): Promise<UpdateCheckResult> {
  const packageName = input.packageName || "@task-handoff/node-agent";
  const { version: availableVersion, checkedAt } = await source.version(packageName, input.channel);
  if (!availableVersion) {
    return unavailableNpmRelease({
      channel: input.channel,
      currentVersion: input.currentVersion,
      impact: input.impact,
      checkedAt,
    });
  }
  const updateAvailable = isNewerVersion(input.currentVersion, availableVersion)
    || (input.relatedCurrentVersions || []).some((version) => isNewerVersion(version, availableVersion));
  return UpdateCheckResultSchema.parse({
    source: "npm",
    channel: input.channel,
    currentVersion: input.currentVersion,
    availableVersion,
    runtimeArtifacts: input.runtimeArtifacts || [],
    impact: input.impact || emptyUpdateImpact(),
    updateAvailable,
    checkedAt,
  });
}

export async function checkNodeAgentUpdate(
  input: NodeUpdateLookup & { runCommand: CommandRunner },
  source = new NpmUpdateReleaseSource(input.runCommand),
): Promise<UpdateCheckResult> {
  const check = await discoverNodeAgentUpdate(input, source);
  if (!check.updateAvailable) return check;
  const packageName = input.packageName || "@task-handoff/node-agent";
  const integrity = await npmIntegrity(input.runCommand, packageName, check.availableVersion);
  return { ...check, artifactRef: `npm:${packageName}@${check.availableVersion}#${integrity}` };
}

function emptyUpdateImpact(): UpdateCheckResult["impact"] {
  return {
    runningInstanceCount: 0,
    stoppedInstanceCount: 0,
    activeInstanceCount: 0,
    restartInstanceCount: 0,
    runningInstanceIds: [],
    stoppedInstanceIds: [],
    activeInstanceIds: [],
  };
}

export function sanitizeStoredUpdateJob(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const source = input as Record<string, unknown>;
  const timestamp = typeof source.updatedAt === "string" ? source.updatedAt : now();
  const target = source.target && typeof source.target === "object" && !Array.isArray(source.target)
    ? source.target as Record<string, unknown>
    : undefined;
  const legacyInstanceJob = target?.component === "controlled-instance";
  const statusMap: Record<string, UpdateJob["status"]> = {
    updating: "updating-node",
    downloading: "updating-node",
    installing: "updating-node",
    restarting: "restarting-node",
    completed: "succeeded",
    success: "succeeded",
    error: "failed",
  };
  const knownStatuses = new Set<UpdateJob["status"]>(["queued", "updating-node", "restarting-node", "converging-instances", "succeeded", "degraded", "failed"]);
  const rawStatus = typeof source.status === "string" ? source.status : "queued";
  const status = legacyInstanceJob
    ? "failed"
    : knownStatuses.has(rawStatus as UpdateJob["status"])
      ? rawStatus as UpdateJob["status"]
      : statusMap[rawStatus] || "failed";
  const desiredVersion = typeof source.toVersion === "string" && source.toVersion ? source.toVersion : "unknown";
  const impact = NodeUpdateImpactSchema.strip().safeParse(source.impact).success
    ? NodeUpdateImpactSchema.strip().parse(source.impact)
    : emptyUpdateImpact();
  const error = legacyInstanceJob
    ? { code: "LEGACY_INSTANCE_UPDATE_RETIRED", message: "Independent controlled-instance update jobs were retired in favor of Node reconciliation.", retryable: false }
    : status === "failed" && !source.error && !knownStatuses.has(rawStatus as UpdateJob["status"]) && !(rawStatus in statusMap)
      ? { code: "NODE_UPDATE_FAILED", message: `Stored update job used an unknown status: ${rawStatus}.`, retryable: false }
    : typeof source.error === "string"
      ? { code: "NODE_UPDATE_FAILED", message: source.error, retryable: false }
    : RuntimeConvergenceErrorSchema.strip().safeParse(source.error).success
      ? RuntimeConvergenceErrorSchema.strip().parse(source.error)
      : source.error && typeof source.error === "object"
        ? { code: "NODE_UPDATE_FAILED", message: typeof (source.error as Record<string, unknown>).message === "string" ? (source.error as Record<string, unknown>).message : "Stored update job contained an unknown error.", retryable: false }
        : undefined;
  const { target: _legacyTarget, error: _storedError, ...rest } = source;
  const fallbackRollout = {
    phase: status === "succeeded" ? "succeeded" : status === "failed" ? "failed" : status || "queued",
    desiredVersion,
    expectedInstanceIds: [],
    expectedInstanceCount: 0,
    matchedInstanceCount: 0,
    pendingInstanceCount: 0,
    failedInstanceCount: legacyInstanceJob || status === "failed" ? 1 : 0,
    deferredInstanceCount: 0,
  };
  const parsedRollout = NodeRolloutSummarySchema.strip().safeParse(source.rollout);
  return {
    ...rest,
    source: "npm",
    status,
    impact,
    runtimeArtifacts: Array.isArray(source.runtimeArtifacts)
      ? source.runtimeArtifacts.flatMap((artifact) => {
          const parsed = RuntimeArtifactIdentitySchema.strip().safeParse(artifact);
          return parsed.success ? [parsed.data] : [];
        })
      : [],
    rollout: parsedRollout.success ? parsedRollout.data : fallbackRollout,
    ...(error ? { error } : {}),
    ...(legacyInstanceJob ? { completedAt: source.completedAt || timestamp } : {}),
  };
}

export class NodeUpdateJobs {
  readonly records: JsonCollection<UpdateJob>;
  private readonly directory: string;
  private readonly listeners = new Set<(job: UpdateJob) => void>();

  constructor(paths: NodeAgentStorePaths) {
    this.directory = paths.updatesDir;
    this.records = new JsonCollection(paths.updatesDir, { schema: UpdateJobSchema, sanitize: sanitizeStoredUpdateJob });
  }

  init() {
    this.records.init();
  }

  list() {
    return this.records.list().sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  watchCommits(listener: (job: UpdateJob) => void, onError: (error: unknown) => void) {
    this.init();
    const observed = new Map<string, string>();
    const notify = (job: UpdateJob) => {
      const fingerprint = JSON.stringify(job);
      if (observed.get(job.id) === fingerprint) return;
      observed.set(job.id, fingerprint);
      listener(job);
    };
    const watcher = fs.watch(this.directory, { persistent: false }, (_event, name) => {
      try {
        if (name === null) {
          for (const job of this.list()) notify(job);
        } else if (name.endsWith(".json")) {
          const job = this.records.get(name.slice(0, -5));
          if (job) notify(job);
        }
      } catch (error) {
        onError(error);
      }
    });
    watcher.on("error", onError);
    for (const job of this.list()) observed.set(job.id, JSON.stringify(job));
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
      watcher.close();
    };
  }

  private put(job: UpdateJob) {
    const committed = this.records.put(job);
    for (const listener of this.listeners) listener(committed);
    return committed;
  }

  create(nodeId: string, check: UpdateCheckResult) {
    const timestamp = now();
    return this.put(UpdateJobSchema.parse({
      id: createId("update"),
      nodeId,
      source: check.source,
      channel: check.channel,
      fromVersion: check.currentVersion,
      toVersion: check.availableVersion,
      artifactRef: check.artifactRef,
      runtimeArtifacts: check.runtimeArtifacts,
      impact: check.impact,
      status: "queued",
      // Compatibility for v0.0.32: these required wire fields used to own
      // instance convergence. Server update jobs now end at Node Agent restart.
      rollout: {
        phase: "queued",
        desiredVersion: check.availableVersion,
        expectedInstanceIds: [],
        expectedInstanceCount: 0,
        matchedInstanceCount: 0,
        pendingInstanceCount: 0,
        failedInstanceCount: 0,
        deferredInstanceCount: 0,
      },
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
  }

  patch(id: string, patch: Partial<UpdateJob>) {
    const current = this.records.get(id);
    if (!current) throw Object.assign(new Error(`Update job ${id} was not found.`), { statusCode: 404, code: "UPDATE_JOB_NOT_FOUND" });
    return this.put(UpdateJobSchema.parse({ ...current, ...patch, id, createdAt: current.createdAt, updatedAt: now() }));
  }

  reconcileServerUpdates(nodeVersion: string, options: { processStarted?: boolean } = {}) {
    if (options.processStarted) {
      // Compatibility for v0.0.22-v0.0.24: recover jobs stranded before the
      // packaged worker's first transition so they no longer block retries.
      for (const queued of this.list().filter((candidate) => candidate.status === "queued")) {
        this.patch(queued.id, {
          status: "failed",
          rollout: { ...queued.rollout, phase: "failed" },
          error: {
            code: "NODE_UPDATE_FAILED",
            message: "The node agent restarted before the update worker claimed this job.",
            retryable: true,
          },
          completedAt: now(),
        });
      }
    }
    // Compatibility for v0.0.32: close jobs that were persisted while waiting
    // for instances; the restarted Node Agent owns that convergence separately.
    for (const persisted of this.list().filter((candidate) => ["updating-node", "restarting-node", "converging-instances"].includes(candidate.status))) {
      if (options.processStarted
        && ["restarting-node", "converging-instances"].includes(persisted.status)
        && nodeVersion !== persisted.toVersion) {
        this.patch(persisted.id, {
          status: "failed",
          rollout: { ...persisted.rollout, phase: "failed", nodeVersion },
          error: {
            code: "NODE_UPDATE_FAILED",
            message: `Node agent restarted with version ${nodeVersion}, expected ${persisted.toVersion}.`,
            retryable: false,
          },
          completedAt: now(),
        });
        continue;
      }
      if (nodeVersion !== persisted.toVersion) continue;
      this.patch(persisted.id, {
        status: "succeeded",
        rollout: {
          ...persisted.rollout,
          phase: "succeeded",
          nodeVersion,
          expectedInstanceIds: [],
          expectedInstanceCount: 0,
          matchedInstanceCount: 0,
          pendingInstanceCount: 0,
          failedInstanceCount: 0,
          deferredInstanceCount: 0,
        },
        error: undefined,
        completedAt: now(),
      });
    }
  }

}
