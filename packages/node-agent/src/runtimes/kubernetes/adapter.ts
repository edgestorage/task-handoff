import { podStartupFailure } from "./observation.ts";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import type { KubernetesObject, V1Deployment, V1Pod, V1Service } from "@kubernetes/client-node";
import type { RuntimeArtifactIdentity } from "@task-handoff/protocol/control-plane";
import type { ResolvedRuntimeArtifact } from "../../runtime-artifacts.ts";
import type { ExecutorContext, ExecutorStartResult, InstanceDeleteInput, InstanceDeleteResult, ManagedRuntimeAdapter, RuntimeLiveness } from "../contracts.ts";
import { instanceResourceName, instanceSelector, assertResourceOwned } from "./ownership.ts";
import { buildInstanceClaim, buildInstanceDeployment, buildInstanceSecret, buildInstanceService, kubernetesInstanceWebUrl, kubernetesOwner, workloadMetadata,
  KUBERNETES_INSTANCE_PORT, KUBERNETES_OPERATION_ANNOTATION, KUBERNETES_RELEASE_ANNOTATION } from "./builders.ts";
import type { KubernetesRuntimeClient, KubernetesWatchKind } from "./client.ts";
import type { KubernetesProfile } from "./profile.ts";
import type { KubernetesClaimRepository, RetainedClaim } from "../../persistence/topology-repository.ts";

const allocationAnnotation = "taskhandoff.com/storage-allocation";

export type KubernetesAdapterOptions = {
  claims: Pick<KubernetesClaimRepository, "get" | "bind">;
  profile: KubernetesProfile; client: KubernetesRuntimeClient;
  bootstrapImage(): Promise<string>;
  artifact(): Promise<ResolvedRuntimeArtifact>;
  nodeAgentUrl: string;
  enabled(): boolean;
  operationCurrent(context: ExecutorContext): boolean;
  registered(context: ExecutorContext, processIncarnationId: string): boolean;
  verifyActive(pod: V1Pod): Promise<{ identity: RuntimeArtifactIdentity; processIncarnationId: string }>;
  timeoutMs?: number;
};

function failure(code: string, message: string, statusCode = 409) {
  return Object.assign(new Error(message), { code, statusCode });
}
function identityMatches(actual: RuntimeArtifactIdentity, expected: RuntimeArtifactIdentity) {
  return (["packageName", "version", "platform", "arch", "formatVersion", "launcherAbi", "entrypoint", "sha256"] as const)
    .every((key) => actual[key] === expected[key]);
}

/** Kubernetes owns processes; the Agent owns accepted lifecycle requests. */
export class KubernetesRuntimeAdapter implements ManagedRuntimeAdapter {
  readonly managedArtifacts = true as const;
  readonly webOriginScope = "adapter" as const;
  private readonly options: KubernetesAdapterOptions;
  private readonly waiters = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private closed = false;
  private readonly privateConfigHashes = new Map<string, { uid: string; hash: string }>();

  constructor(options: KubernetesAdapterOptions) {
    this.options = options;
    this.unsubscribe = options.client.onChange(() => this.notify());
  }
  notify() { for (const waiter of this.waiters) waiter(); }
  workspaceProvisioning() { return { managed: true, localFolder: false, git: true }; }
  close() { this.closed = true; this.unsubscribe(); this.notify(); }

  private assertRunningAllowed(context: ExecutorContext) {
    context.signal?.throwIfAborted();
    if (!this.options.enabled()) throw failure("CAPABILITY_UNAVAILABLE", "Kubernetes start and upgrade are disabled.");
    if (!this.options.operationCurrent(context) || ["stop", "delete"].includes(context.operationIntent?.action ?? "")) {
      throw failure("INSTANCE_OPERATION_SUPERSEDED", "The accepted instance operation no longer permits running.");
    }
    for (const kind of ["Deployment", "Pod", "Service", "Secret", "PersistentVolumeClaim"] as const) this.snapshot(kind);
  }
  private metadata(context: ExecutorContext, role: Parameters<typeof workloadMetadata>[2]) {
    return workloadMetadata(kubernetesOwner(context), this.options.profile, role);
  }
  private deploymentSpec(context: ExecutorContext) {
    return { apiVersion: "apps/v1", kind: "Deployment", metadata: this.metadata(context, "deployment") };
  }
  private snapshot<T extends KubernetesObject>(kind: KubernetesWatchKind): T[] {
    const snapshot = this.options.client.snapshot(kind);
    if (snapshot.stale) throw failure("KUBERNETES_OBSERVATION_STALE", "Kubernetes observations are stale; waiting for a fresh list/watch snapshot.");
    return [...snapshot.objects.values()] as T[];
  }
  private pods(context: ExecutorContext) {
    const selector = instanceSelector(kubernetesOwner(context));
    return this.snapshot<V1Pod>("Pod").filter((pod) => Object.entries(selector).every(([key, value]) => pod.metadata?.labels?.[key] === value));
  }
  private deployment(context: ExecutorContext) {
    const expected = this.deploymentSpec(context);
    const deployment = this.snapshot<V1Deployment>("Deployment").find((value) => value.metadata?.name === expected.metadata.name);
    if (deployment) assertResourceOwned(deployment, expected);
    return deployment;
  }
  private waitFor<T>(read: () => T | undefined, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      let lastError: unknown;
      const finish = (error?: unknown, value?: T) => {
        clearTimeout(timer); this.waiters.delete(check); signal?.removeEventListener("abort", abort);
        if (error) reject(error); else resolve(value!);
      };
      const check = () => {
        if (this.closed) return finish(failure("KUBERNETES_ADAPTER_CLOSED", "Kubernetes observer has shut down."));
        if (signal?.aborted) return finish(signal.reason ?? new Error("Operation aborted."));
        try { const value = read(); if (value !== undefined) finish(undefined, value); }
        catch (error) {
          if ((error as { code?: string }).code !== "KUBERNETES_OBSERVATION_STALE") return finish(error);
          lastError = error;
        }
      };
      const abort = () => check();
      const timer = setTimeout(() => finish(lastError ?? failure("KUBERNETES_OPERATION_TIMEOUT", "Kubernetes operation is still pending; the accepted intent is retained.")), this.options.timeoutMs ?? 180_000);
      timer.unref?.();
      this.waiters.add(check); signal?.addEventListener("abort", abort, { once: true }); check();
    });
  }

  artifactTarget() { return Promise.resolve({ platform: "linux", arch: this.options.profile.architecture === "amd64" ? "x64" : "arm64", launcherAbi: 1 }); }

  async prepareRuntime(context: ExecutorContext, artifact: ResolvedRuntimeArtifact) {
    this.assertRunningAllowed(context);
    const bundled = await this.options.artifact();
    if (!identityMatches(artifact.identity, bundled.identity)) throw failure("INSTANCE_RUNTIME_ARTIFACT_INVALID", "Requested artifact does not match the current Node Agent release.");
    await this.options.bootstrapImage();
    // Deliberately no Kubernetes mutation: prepare may run only after drain,
    // while activation belongs to restart and the next Pod's initContainer.
  }

  private storageOwner(context: ExecutorContext) {
    const owner = kubernetesOwner(context);
    return { ...owner, instanceId: this.options.claims.get(owner.instanceId)?.storageOwnerId ?? owner.instanceId };
  }

  async verifyRetained(nodeId: string, record: RetainedClaim, cleanup: boolean) {
    const owner = { nodeId, runtimeId: record.recovery.runtimeId, instanceId: record.storageOwnerId };
    const spec = buildInstanceClaim(owner, this.options.profile);
    const claim = await this.options.client.resources.read(spec);
    if (!claim && cleanup && record.deleting) return;
    if (!claim) throw failure('KUBERNETES_STORAGE_MISSING', 'Retained volume is missing.');
    assertResourceOwned(claim, spec);
    if (claim.metadata?.uid !== record.claimUid || (!cleanup && claim.metadata?.deletionTimestamp)
      || (record.allocationId && claim.metadata?.annotations?.[allocationAnnotation] !== record.allocationId)) {
      throw failure('KUBERNETES_STORAGE_CHANGED', 'Retained volume identity changed.');
    }
    if (!await this.options.client.confirmClaimUnused(spec.metadata!.name!)) {
      throw failure('KUBERNETES_STORAGE_IN_USE', 'Retained volume is still in use.');
    }
    return spec;
  }

  async cleanupRetained(nodeId: string, record: RetainedClaim, beginCleanup: () => void) {
    const spec = await this.verifyRetained(nodeId, record, true);
    if (!spec) return;
    beginCleanup();
    await this.options.client.resources.delete(spec, record.claimUid);
    await this.waitFor(() => !this.snapshot('PersistentVolumeClaim').some((claim) => claim.metadata?.uid === record.claimUid) ? true : undefined);
    if ((await this.options.client.resources.read(spec))?.metadata?.uid === record.claimUid) {
      throw failure('KUBERNETES_OPERATION_PENDING', 'Volume deletion is still pending.');
    }
  }

  private verifyClaim(context: ExecutorContext, claim: KubernetesObject, deleting = false) {
    const id = context.instance.id;
    const recorded = this.options.claims.get(id);
    const uid = claim.metadata?.uid;
    assertResourceOwned(claim, buildInstanceClaim(this.storageOwner(context), this.options.profile));
    if (!uid || (!deleting && claim.metadata?.deletionTimestamp)
      || (recorded?.claimUid && recorded.claimUid !== uid)
      || (recorded?.allocationId && claim.metadata?.annotations?.[allocationAnnotation] !== recorded.allocationId)) {
      throw failure("KUBERNETES_STORAGE_CHANGED", "The original instance volume is unavailable or has been replaced. Restore it before continuing.");
    }
    if (!recorded?.claimUid) this.options.claims.bind(id, uid);
    return uid;
  }

  private async ensureClaim(context: ExecutorContext) {
    const { client, profile, claims } = this.options;
    const claim = buildInstanceClaim(this.storageOwner(context), profile);
    const existing = await client.resources.read(claim);
    if (existing) return this.verifyClaim(context, existing);
    const allocation = claims.get(context.instance.id);
    if (!allocation?.allocationId || allocation.claimUid) {
      throw failure("KUBERNETES_STORAGE_MISSING", "The original instance volume is missing. Restore it before continuing.");
    }
    this.assertRunningAllowed(context);
    claim.metadata!.annotations = { [allocationAnnotation]: allocation.allocationId };
    return this.verifyClaim(context, await client.resources.create(claim));
  }

  private async ensureResources(context: ExecutorContext) {
    this.assertRunningAllowed(context);
    const { client, profile } = this.options;
    const owner = kubernetesOwner(context);
    if (!context.privateConfigPath) throw failure("INSTANCE_PRIVATE_CONFIG_MISSING", "Instance private configuration is missing.");
    await this.ensureClaim(context);
    this.assertRunningAllowed(context);
    await client.resources.apply(buildInstanceService(owner, profile), () => this.assertRunningAllowed(context));
    await this.syncPrivateConfig(context);
  }

  async syncPrivateConfig(context: ExecutorContext, existingOnly = false) {
    if (!context.privateConfigPath) throw failure("INSTANCE_PRIVATE_CONFIG_MISSING", "Instance private configuration is missing.");
    const value = await fs.readFile(context.privateConfigPath, "utf8");
    const spec = buildInstanceSecret(kubernetesOwner(context), this.options.profile, value);
    const current = this.snapshot('Secret').find((v) => v.metadata?.name === spec.metadata!.name);
    if (!current && existingOnly) return;
    const hash = createHash('sha256').update(value).digest('hex');
    const previous = this.privateConfigHashes.get(context.instance.id);
    if (current?.metadata?.uid && previous?.uid === current.metadata.uid && previous.hash === hash) return;
    this.assertRunningAllowed(context);
    const applied = await this.options.client.resources.apply(spec, () => this.assertRunningAllowed(context));
    if (applied.metadata?.uid) this.privateConfigHashes.set(context.instance.id, { uid: applied.metadata.uid, hash });
  }

  async repairMissingResources(context: ExecutorContext) {
    this.assertRunningAllowed(context);
    const owner = kubernetesOwner(context);
    const { profile } = this.options;
    const expected = [buildInstanceClaim(this.storageOwner(context), profile), buildInstanceService(owner, profile),
      { apiVersion: 'v1', kind: 'Secret', metadata: this.metadata(context, 'private-config') }];
    let missing = false;
    for (const spec of expected) {
      const current = this.snapshot(spec.kind as KubernetesWatchKind).find((value) => value.metadata?.name === spec.metadata!.name);
      if (current && spec.kind === "PersistentVolumeClaim") this.verifyClaim(context, current);
      else if (current) assertResourceOwned(current, spec);
      else missing = true;
    }
    // A steady-state watch notification must not emit another write/event loop.
    if (missing) await this.ensureResources(context);
  }

  restartPending(context: ExecutorContext) {
    const deployment = this.deployment(context);
    return deployment?.spec?.replicas !== 1 || deployment.spec.template.metadata?.annotations?.[KUBERNETES_OPERATION_ANNOTATION]
      !== String(context.operationIntent?.requestRevision ?? context.instance.stateRevision);
  }

  private async scaleZero(context: ExecutorContext, beforeReplacement?: () => void) {
    const expected = this.deploymentSpec(context);
    const current = await this.options.client.resources.read<V1Deployment>(expected);
    let accepted = current;
    if (current?.spec && current.spec.replicas !== 0) {
      beforeReplacement?.();
      accepted = await this.options.client.resources.apply({ ...expected, spec: { ...current.spec, replicas: 0 } }, beforeReplacement);
    }
    await this.waitFor(() => {
      const deployment = this.deployment(context);
      if (current && deployment?.metadata?.uid === current.metadata?.uid
        && (deployment.spec?.replicas !== 0 || (deployment.status?.observedGeneration ?? 0) < (accepted?.metadata?.generation ?? 0))) return;
      // Includes terminating and not-ready Pods. Never force-delete or treat a
      // node-unreachable Pod as dead: RWOP does not replace node fencing.
      return this.pods(context).length === 0 ? true : undefined;
    }, context.signal);
    if (!await this.options.client.confirmNoPods(kubernetesOwner(context))) {
      throw failure("KUBERNETES_OPERATION_PENDING", "Waiting for old Pods to terminate; no replacement is allowed yet.");
    }
  }

  async start(context: ExecutorContext): Promise<ExecutorStartResult> {
    this.assertRunningAllowed(context);
    await this.ensureResources(context);
    const artifact = await this.options.artifact();
    const bootstrapImage = await this.options.bootstrapImage();
    this.assertRunningAllowed(context);
    const plan = buildInstanceDeployment({ context, storageOwner: this.storageOwner(context), profile: this.options.profile, artifact: artifact.identity, bootstrapImage, nodeAgentUrl: this.options.nodeAgentUrl, replicas: 1 });
    const existing = await this.options.client.resources.read<V1Deployment>(this.deploymentSpec(context));
    const sameRelease = existing?.spec?.template.metadata?.annotations?.[KUBERNETES_RELEASE_ANNOTATION] === artifact.identity.sha256
      && existing.spec.template.spec?.initContainers?.[0]?.image === bootstrapImage;
    // Ordinary recovery reattaches to an already running same-release Pod. It
    // must not change the request annotation and accidentally roll that Pod.
    if (existing?.spec?.replicas === 1 && sameRelease) {
      return this.ready(context, existing);
    }
    await this.scaleZero(context, () => this.assertRunningAllowed(context));
    this.assertRunningAllowed(context);
    await this.ensureClaim(context);
    this.assertRunningAllowed(context);
    const applied = await this.options.client.resources.apply(plan, () => this.assertRunningAllowed(context));
    return this.ready(context, applied);
  }
  private async ready(context: ExecutorContext, expected: V1Deployment): Promise<ExecutorStartResult> {
    const pod = await this.waitFor(() => {
      this.assertRunningAllowed(context);
      const deployment = this.deployment(context);
      if (deployment?.metadata?.uid !== expected.metadata?.uid
        || (deployment.status?.observedGeneration ?? 0) < (expected.metadata?.generation ?? 0)
        || deployment.spec?.replicas !== 1) return;
      const annotations = expected.spec?.template.metadata?.annotations;
      const pods = this.pods(context);
      const pod = pods.length === 1 ? pods[0] : undefined;
      const currentTemplate = pod && Object.entries(annotations ?? {}).every(([key, value]) => pod.metadata?.annotations?.[key] === value);
      if (pod && currentTemplate && !pod.metadata?.deletionTimestamp) {
        const diagnostic = podStartupFailure(pod);
        if (diagnostic) throw failure(diagnostic.code, diagnostic.message);
      }
      if (!pod || pod.metadata?.deletionTimestamp
        || !currentTemplate
        || pod.status?.phase !== "Running" || !pod.status.conditions?.some((condition) => condition.type === "Ready" && condition.status === "True")
        ) return;
      return pod;
    }, context.signal);
    const active = await this.options.verifyActive(pod);
    if (!identityMatches(active.identity, (await this.options.artifact()).identity)) throw failure("INSTANCE_RUNTIME_ARTIFACT_INVALID", "Active Pod runtime does not match the bundled release.");
    await this.waitFor(() => {
      this.assertRunningAllowed(context);
      const current = this.pods(context);
      if (current.length !== 1 || current[0].metadata?.uid !== pod.metadata?.uid || current[0].metadata?.deletionTimestamp) return;
      return this.options.registered(context, active.processIncarnationId) ? true : undefined;
    }, context.signal);
    await this.ensureClaim(context);
    this.assertRunningAllowed(context);
    const timestamp = new Date().toISOString();
    const web = kubernetesInstanceWebUrl(kubernetesOwner(context), this.options.profile);
    return { status: "registering", runtime: { kind: "kubernetes", containerName: instanceResourceName(kubernetesOwner(context), 'deployment') },
      // Session event streaming and every instance proxy consume this internal
      // Service origin. Without it Kubernetes instances can serve snapshots
      // through the adapter yet never connect to the authoritative event stream.
      target: { strategy: "node-proxy", status: "unknown", web, api: `${web}/api` },
      workspace: { path: context.project.source.type === 'git-repository' && context.project.source.clone?.subdirectory
        ? `/workspace/${context.project.source.clone.subdirectory}` : '/workspace', status: "ready", error: undefined,
        ...(context.instance.workspace?.gitProvisioning ? { gitProvisioning: { ...context.instance.workspace.gitProvisioning, phase: 'ready', error: undefined, updatedAt: timestamp } } : {}) } };
  }

  async stop(context: ExecutorContext): Promise<ExecutorStartResult> {
    await this.scaleZero(context);
    return { status: "stopped", connectionStatus: "offline", agentStatus: "offline", health: "unknown" };
  }

  async restart(context: ExecutorContext, onStopped?: () => void): Promise<ExecutorStartResult> {
    this.assertRunningAllowed(context);
    await this.ensureClaim(context);
    const existing = await this.options.client.resources.read<V1Deployment>(this.deploymentSpec(context));
    const artifact = await this.options.artifact();
    const bootstrapImage = await this.options.bootstrapImage();
    const annotations = existing?.spec?.template.metadata?.annotations;
    const request = String(context.operationIntent?.requestRevision ?? context.instance.stateRevision);
    // API timeout/replay of this same accepted request must not stop the newly
    // created Pod a second time. A new POST has a different request revision.
    if (existing?.spec?.replicas === 1 && annotations?.[KUBERNETES_OPERATION_ANNOTATION] === request
      && annotations[KUBERNETES_RELEASE_ANNOTATION] === artifact.identity.sha256
      && existing.spec.template.spec?.initContainers?.[0]?.image === bootstrapImage) return this.ready(context, existing);
    await this.scaleZero(context, () => this.assertRunningAllowed(context));
    this.assertRunningAllowed(context);
    onStopped?.();
    await this.ensureResources(context);
    this.assertRunningAllowed(context);
    const applied = await this.options.client.resources.apply(buildInstanceDeployment({ context, storageOwner: this.storageOwner(context), profile: this.options.profile,
      artifact: artifact.identity, bootstrapImage, nodeAgentUrl: this.options.nodeAgentUrl, replicas: 1 }), () => this.assertRunningAllowed(context));
    return this.ready(context, applied);
  }

  async runtimeState(context: ExecutorContext): Promise<RuntimeLiveness> {
    try {
      const deployment = this.deployment(context);
      const pods = this.pods(context);
      if (!deployment && pods.length === 0) return "absent";
      if (deployment?.spec?.replicas === 0 && pods.length === 0) return "stopped";
      return pods.some((pod) => pod.status?.phase === "Running" && !pod.metadata?.deletionTimestamp) ? "running" : "unknown";
    } catch { return "unknown"; }
  }

  async resolveInstanceWeb(context: ExecutorContext) {
    const expected = buildInstanceService(kubernetesOwner(context), this.options.profile);
    const service = this.snapshot<V1Service>("Service").find((value) => value.metadata?.name === expected.metadata!.name);
    if (!service) throw failure("NODE_INSTANCE_WEB_ENDPOINT_MISSING", "Instance Service is missing.");
    assertResourceOwned(service, expected);
    const selector = expected.spec!.selector!;
    const pods = this.pods(context);
    if (service.spec?.type !== "ClusterIP" || service.spec.externalName || service.spec.externalIPs?.length
      || !service.spec.clusterIP || service.spec.clusterIP === "None"
      || JSON.stringify(Object.entries(service.spec.selector ?? {}).sort()) !== JSON.stringify(Object.entries(selector).sort())
      || service.spec.ports?.length !== 1 || service.spec.ports[0].port !== KUBERNETES_INSTANCE_PORT
      || service.spec.ports[0].targetPort !== KUBERNETES_INSTANCE_PORT
      || pods.length !== 1 || pods[0].metadata?.deletionTimestamp || !pods[0].status?.conditions?.some((c) => c.type === "Ready" && c.status === "True")) {
      throw failure("NODE_INSTANCE_WEB_ENDPOINT_INVALID", "Instance Service and current Pod could not be verified.");
    }
    return kubernetesInstanceWebUrl(kubernetesOwner(context), this.options.profile);
  }
  resolveNodeAgentUrl() { return Promise.resolve(this.options.nodeAgentUrl); }

  async inspectRuntime(context: ExecutorContext, expected: RuntimeArtifactIdentity) {
    const deployment = this.deployment(context);
    const pods = this.pods(context);
    const pod = pods.length === 1 ? pods[0] : undefined;
    if (!deployment || deployment.spec?.replicas !== 1) return false;
    if (!pod || pod.metadata?.deletionTimestamp
      || (deployment.status?.observedGeneration ?? 0) < (deployment.metadata?.generation ?? 0)
      || !Object.entries(deployment.spec?.template.metadata?.annotations ?? {}).every(([key, value]) => pod.metadata?.annotations?.[key] === value)
      || !pod.status?.conditions?.some((c) => c.type === "Ready" && c.status === "True")) {
      throw failure("KUBERNETES_OPERATION_PENDING", "The current Pod is not yet available for runtime verification.");
    }
    if (pod.metadata?.annotations?.[KUBERNETES_RELEASE_ANNOTATION] !== expected.sha256) return false;
    const uid = pod.metadata?.uid;
    const actual = await this.options.verifyActive(pod);
    return identityMatches(actual.identity, expected) && this.options.registered(context, actual.processIncarnationId) && this.pods(context).length === 1 && this.pods(context)[0].metadata?.uid === uid;
  }

  async delete(context: ExecutorContext, input: InstanceDeleteInput): Promise<InstanceDeleteResult> {
    const { client, profile } = this.options;
    const owner = kubernetesOwner(context);
    await this.scaleZero(context);
    const deployment = this.deploymentSpec(context);
    await client.resources.delete(deployment);
    await this.waitFor(() => !this.deployment(context) && this.pods(context).length === 0 ? true : undefined, context.signal);
    const secret = { apiVersion: "v1", kind: "Secret", metadata: this.metadata(context, "private-config") };
    const service = buildInstanceService(owner, profile);
    for (const [spec, kind] of [[service, "Service"], [secret, "Secret"]] as const) {
      await client.resources.delete(spec);
      await this.waitFor(() => !this.snapshot(kind).some((value) => value.metadata?.name === spec.metadata!.name) ? true : undefined, context.signal);
    }
    const claim = buildInstanceClaim(this.storageOwner(context), profile);
    const existed = await client.resources.read(claim);
    if (!input.deleteVolumes && existed) this.verifyClaim(context, existed);
    if (!input.deleteVolumes && !existed && this.options.claims.get(context.instance.id)?.claimUid) {
      throw failure('KUBERNETES_STORAGE_MISSING', 'Cannot retain a missing volume.');
    }
    if (input.deleteVolumes && existed) {
      const uid = this.verifyClaim(context, existed, true);
      await client.resources.delete(claim, uid);
      await this.waitFor(() => !this.snapshot("PersistentVolumeClaim").some((value) => value.metadata?.name === claim.metadata!.name) ? true : undefined, context.signal);
    }
    const status = !existed ? "missing" as const : input.deleteVolumes ? "deleted" as const : "retained" as const;
    const volumeResults = (["data", "agent-home", "workspace"] as const).map((role) => ({
      role, name: claim.metadata!.name!, mountPath: role === "agent-home" ? "/home/agent" : `/${role}`, status,
    }));
    return { instanceId: context.instance.id, containerDeleted: true, completed: true, volumeResults,
      deletedVolumes: volumeResults.filter((value) => value.status === "deleted"), retainedVolumes: volumeResults.filter((value) => value.status === "retained") };
  }
}
