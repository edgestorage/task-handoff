import { KubernetesStreamWatch } from './stream-watch.ts';
import { AppsV1Api, CoreV1Api, Exec, KubeConfig, KubernetesObjectApi, type KubernetesListObject, type KubernetesObject, type V1Pod } from "@kubernetes/client-node";
import { Writable } from "node:stream";
import { RuntimeArtifactIdentitySchema, type RuntimeArtifactIdentity } from "@task-handoff/protocol/control-plane";
import { instanceSelector, ownerSelector, selectorString, type KubernetesInstanceOwner } from "./ownership.ts";
import type { KubernetesProfile } from "./profile.ts";
import { KubernetesOwnedResources, kubernetesApiError } from "./resources.ts";
import { KubernetesResourceWatch, type KubernetesWatchSnapshot } from "./watch.ts";

export const KUBERNETES_WATCH_KINDS = ["Deployment", "Pod", "Service", "Secret", "PersistentVolumeClaim"] as const;
export type KubernetesWatchKind = typeof KUBERNETES_WATCH_KINDS[number];
export const KUBERNETES_AGENT_CONTAINER_NAME = "node-agent";

export function kubernetesDeploymentReady(bootstrapReady: boolean, client?: Pick<KubernetesRuntimeClient, 'isStale'>) {
  return bootstrapReady && !!client && KUBERNETES_WATCH_KINDS.every(kind => !client.isStale(kind));
}

export type PodIdentity = { name: string; namespace: string; uid: string };
type ClientOptions = {
  profile: KubernetesProfile; nodeId: string; runtimeId: string;
  changed(kind: KubernetesWatchKind, snapshot: KubernetesWatchSnapshot, instanceLabels?: ReadonlySet<string>): void;
};

/** Downward API identity plus the named main container, never an imageID/sidecar. */
export function resolveBootstrapImage(pod: V1Pod, expected: PodIdentity & {
  packageVersion: string; platform: string; arch: string;
}, artifact: RuntimeArtifactIdentity) {
  const containers = pod.spec?.containers.filter((container) => container.name === KUBERNETES_AGENT_CONTAINER_NAME) ?? [];
  const image = containers[0]?.image;
  if (!expected.uid || pod.metadata?.name !== expected.name || pod.metadata.namespace !== expected.namespace
    || pod.metadata.uid !== expected.uid || containers.length !== 1
    || !image || !/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(image)
    || expected.platform !== "linux" || !["x64", "arm64"].includes(expected.arch)
    || artifact.packageName !== "@task-handoff/controlled-instance" || artifact.version !== expected.packageVersion
    || artifact.formatVersion !== 1 || artifact.launcherAbi !== 1
    || artifact.platform !== "linux" || artifact.arch !== "universal") {
    throw Object.assign(new Error("Node Agent Pod, image digest, architecture and bundled artifact identity do not match."), {
      code: "KUBERNETES_BOOTSTRAP_IDENTITY_INVALID", statusCode: 409,
    });
  }
  return image;
}

export function inClusterConfig() {
  const config = new KubeConfig();
  config.loadFromCluster();
  return config;
}

export async function readAgentStorage(identity: PodIdentity, claimName: string, dataDir: string,
  api: Pick<CoreV1Api, 'readNamespacedPod' | 'readNamespacedPersistentVolumeClaim'> = inClusterConfig().makeApiClient(CoreV1Api)) {
  const { namespace, name, uid } = identity;
  const pod = await api.readNamespacedPod({ namespace, name }).catch(error => { throw kubernetesApiError(error); });
  const container = pod.spec?.containers.find(entry => entry.name === KUBERNETES_AGENT_CONTAINER_NAME);
  const mount = container?.volumeMounts?.find(entry => entry.mountPath === dataDir);
  const volume = pod.spec?.volumes?.find(entry => entry.name === mount?.name)?.persistentVolumeClaim;
  if (!uid || pod.metadata?.uid !== uid || pod.metadata.name !== name || pod.metadata.namespace !== namespace || pod.metadata.deletionTimestamp
    || !mount || mount.readOnly || mount.subPath || mount.subPathExpr || !volume || volume.readOnly || volume.claimName !== claimName) {
    throw new Error('Node Agent data mount does not match its Pod identity and designated claim. Restore the original deployment.');
  }
  const claim = await api.readNamespacedPersistentVolumeClaim({ namespace, name: claimName }).catch(error => { throw kubernetesApiError(error); });
  const rwop = (modes?: string[]) => modes?.length === 1 && modes[0] === 'ReadWriteOncePod';
  if (!claim.metadata?.uid || claim.metadata.deletionTimestamp || claim.metadata.namespace !== namespace || claim.metadata.name !== claimName
    || claim.status?.phase !== 'Bound' || !claim.spec?.volumeName || !claim.spec.storageClassName || claim.spec.volumeMode !== 'Filesystem'
    || !rwop(claim.spec.accessModes) || !rwop(claim.status.accessModes)) {
    throw new Error('Node Agent requires a bound ReadWriteOncePod filesystem PVC with a storage class. Check the original claim and CSI events.');
  }
  return { uid: claim.metadata.uid, storageClassName: claim.spec.storageClassName };
}

export function inClusterKubernetesClient(options: ClientOptions) {
  return new KubernetesRuntimeClient(inClusterConfig(), options);
}

export class KubernetesRuntimeClient {
  readonly resources: KubernetesOwnedResources;
  private readonly core: CoreV1Api;
  private readonly apps: AppsV1Api;
  private readonly exec: Exec;
  private readonly namespace: string;
  private readonly listeners = new Set<() => void>();
  private readonly watches: Map<KubernetesWatchKind, KubernetesResourceWatch>;

  constructor(config: KubeConfig, options: ClientOptions) {
    const { namespace } = options.profile;
    this.namespace = namespace;
    this.core = config.makeApiClient(CoreV1Api);
    const apps = config.makeApiClient(AppsV1Api);
    this.apps = apps;
    this.exec = new Exec(config);
    const sdkWatch = new KubernetesStreamWatch(config);
    const labelSelector = selectorString(ownerSelector(options.nodeId, options.runtimeId));
    this.resources = new KubernetesOwnedResources(KubernetesObjectApi.makeApiClient(config), namespace);
    const endpoints: [KubernetesWatchKind, string, string, (cursor?: string) => Promise<KubernetesListObject<KubernetesObject>>][] = [
      ["Deployment", "apps/v1", "deployments", (cursor) => apps.listNamespacedDeployment({ namespace, labelSelector, limit: 500, _continue: cursor })],
      ["Pod", "v1", "pods", (cursor) => this.core.listNamespacedPod({ namespace, labelSelector, limit: 500, _continue: cursor })],
      ["Service", "v1", "services", (cursor) => this.core.listNamespacedService({ namespace, labelSelector, limit: 500, _continue: cursor })],
      ["Secret", "v1", "secrets", (cursor) => this.core.listNamespacedSecret({ namespace, labelSelector, limit: 500, _continue: cursor })],
      ["PersistentVolumeClaim", "v1", "persistentvolumeclaims", (cursor) => this.core.listNamespacedPersistentVolumeClaim({ namespace, labelSelector, limit: 500, _continue: cursor })],
    ];
    this.watches = new Map(endpoints.map(([kind, apiVersion, plural, list]) => [kind, new KubernetesResourceWatch({
      watch: sdkWatch,
      path: `${apiVersion === "v1" ? "/api/v1" : "/apis/apps/v1"}/namespaces/${namespace}/${plural}`,
      labelSelector,
      metadataOnly: kind === "Secret",
      list: async (cursor) => {
        const page = await list(cursor);
        return { metadata: page.metadata ?? {}, items: page.items.map((item) => ({ ...item, kind, apiVersion })) };
      },
      changed: (snapshot, labels) => { options.changed(kind, snapshot, labels); for (const listener of this.listeners) listener(); },
    })]));
  }

  onChange(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

  start() { for (const watcher of this.watches.values()) watcher.start(); }
  async stop() { await Promise.all([...this.watches.values()].map((watcher) => watcher.stop())); }
  isStale(kind: KubernetesWatchKind) { return this.watches.get(kind)!.isStale(); }
  snapshot(kind: KubernetesWatchKind) { return this.watches.get(kind)!.snapshot(); }

  private async request<T>(request: Promise<T>): Promise<T> {
    try { return await request; } catch (error) { throw kubernetesApiError(error); }
  }

  /** Explicit operation confirmation, never a periodic observation poll. */
  async confirmNoPods(owner: KubernetesInstanceOwner) {
    const page = await this.request(this.core.listNamespacedPod({ namespace: this.namespace, labelSelector: selectorString(instanceSelector(owner)), limit: 1 }));
    return page.items.length === 0;
  }

  async confirmClaimUnused(name: string) {
    const referencesClaim = (volume: { persistentVolumeClaim?: { claimName: string } }) => volume.persistentVolumeClaim?.claimName === name;
    let cursor: string | undefined;
    do {
      const page = await this.request(this.core.listNamespacedPod({ namespace: this.namespace, limit: 100, _continue: cursor }));
      if (page.items.some((pod) => pod.spec?.volumes?.some(referencesClaim))) return false;
      cursor = page.metadata?._continue;
    } while (cursor);
    do {
      const page = await this.request(this.apps.listNamespacedDeployment({ namespace: this.namespace, limit: 100, _continue: cursor }));
      if (page.items.some((deployment) => deployment.spec?.template.spec?.volumes?.some(referencesClaim))) return false;
      cursor = page.metadata?._continue;
    } while (cursor);
    return true;
  }

  /** Fixed, bounded verifier. No caller-supplied command or artifact transport. */
  async verifyActive(pod: V1Pod) {
    const name = pod.metadata?.name;
    const uid = pod.metadata?.uid;
    if (!name || !uid || pod.metadata?.namespace !== this.namespace) throw new Error("Invalid verifier Pod identity.");
    const before = await this.request(this.core.readNamespacedPod({ name, namespace: this.namespace }));
    if (before.metadata?.uid !== uid || before.metadata.deletionTimestamp) throw new Error("Verifier Pod was replaced.");
    const script = `const fs=require("node:fs"), cp=require("node:child_process");
const result=cp.spawnSync("node",["/opt/task-handoff/instance-runtime/bootstrap/runtime-installer.mjs","verify-active"],{encoding:"utf8",maxBuffer:32768});
if(result.status!==0)process.exit(1);
const processIncarnationId=fs.readFileSync("/tmp/task-handoff-process-incarnation","utf8");
if(!processIncarnationId||processIncarnationId.length>240)process.exit(1);
process.stdout.write(JSON.stringify({identity:JSON.parse(result.stdout),processIncarnationId}));`;
    const output = await new Promise<string>((resolve, reject) => {
      let socket: Awaited<ReturnType<Exec["exec"]>> | undefined;
      let settled = false;
      let data = "";
      let size = 0;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true; clearTimeout(timer); socket?.close();
        if (error) reject(error); else resolve(data);
      };
      const stream = (capture: boolean) => new Writable({ write(chunk, _encoding, callback) {
        size += chunk.length;
        if (size > 32768) finish(new Error("Runtime verification exceeded its output limit."));
        else if (capture) data += chunk.toString("utf8");
        callback();
      } });
      const timer = setTimeout(() => finish(new Error("Runtime verification timed out.")), 60_000);
      timer.unref?.();
      void this.exec.exec(this.namespace, name, "instance", ["node", "-e", script], stream(true), stream(false), null, false,
        (status) => finish(status.status === "Success" ? undefined : new Error("Active runtime verification failed.")))
        .then((connection) => {
          socket = connection;
          if (settled) { socket.close(); return; }
          socket.once("error", () => finish(new Error("Runtime verification transport failed.")));
          socket.once("close", () => { if (!settled) finish(new Error("Runtime verification closed without an exit status.")); });
        }, () => finish(new Error("Runtime verification could not connect.")));
    });
    const after = await this.request(this.core.readNamespacedPod({ name, namespace: this.namespace }));
    if (after.metadata?.uid !== uid || after.metadata.deletionTimestamp) throw new Error("Verifier Pod was replaced.");
    const parsed = JSON.parse(output) as { identity: unknown; processIncarnationId?: unknown };
    if (typeof parsed.processIncarnationId !== "string" || !parsed.processIncarnationId || parsed.processIncarnationId.length > 240) throw new Error("Invalid runtime process identity.");
    return { identity: RuntimeArtifactIdentitySchema.parse(parsed.identity), processIncarnationId: parsed.processIncarnationId };
  }

  async bootstrapImage(identity: PodIdentity, artifact: RuntimeArtifactIdentity, packageVersion: string) {
    const pod = await this.request(this.core.readNamespacedPod({ name: identity.name, namespace: identity.namespace }));
    return resolveBootstrapImage(pod, { ...identity, packageVersion, platform: process.platform, arch: process.arch }, artifact);
  }
}
