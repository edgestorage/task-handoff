import type { V1Deployment, V1PersistentVolumeClaim, V1Secret, V1Service } from "@kubernetes/client-node";
import { workspaceGitEnvironmentEntries } from "../workspace-git-environment.ts";
import { workspacePlan } from "../workspace-plan.ts";
import type { RuntimeArtifactIdentity } from "@task-handoff/protocol/control-plane";
import type { ExecutorContext } from "../contracts.ts";
import { instanceResourceName, instanceSelector, resourceLabels, type KubernetesInstanceOwner, type KubernetesResourceRole } from "./ownership.ts";
import type { KubernetesProfile } from "./profile.ts";

export const KUBERNETES_INSTANCE_PORT = 8080;
export const KUBERNETES_RUNTIME_ROOT = "/opt/task-handoff/instance-runtime";
export const KUBERNETES_PRIVATE_CONFIG_DIR = "/run/task-handoff/private";
export const KUBERNETES_OPERATION_ANNOTATION = "taskhandoff.com/request-revision";
export const KUBERNETES_RELEASE_ANNOTATION = "taskhandoff.com/release-sha256";
// Match the Docker stop grace window: allow graceful shutdown first, then let
// Kubernetes terminate the process instead of leaving users waiting a minute.
export const KUBERNETES_TERMINATION_GRACE_PERIOD_SECONDS = 10;
export const KUBERNETES_VOLUME_MOUNTS = [
  { subPath: "data", mountPath: "/data" },
  { subPath: "agent-home", mountPath: "/home/agent" },
  { subPath: "workspace", mountPath: "/workspace" },
  { subPath: "runtime", mountPath: KUBERNETES_RUNTIME_ROOT, readOnly: true },
] as const;

export function kubernetesOwner(context: ExecutorContext): KubernetesInstanceOwner {
  return { nodeId: context.node.id, runtimeId: context.runtime.id, instanceId: context.instance.id };
}

export function workloadMetadata(owner: KubernetesInstanceOwner, profile: KubernetesProfile, role: KubernetesResourceRole) {
  return { name: instanceResourceName(owner, role), namespace: profile.namespace, labels: resourceLabels(owner, role) };
}

export function buildInstanceClaim(owner: KubernetesInstanceOwner, profile: KubernetesProfile): V1PersistentVolumeClaim {
  return { apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: workloadMetadata(owner, profile, "storage"), spec: {
    accessModes: ["ReadWriteOncePod"], storageClassName: profile.storage.storageClassName,
    resources: { requests: { storage: profile.storage.capacity } },
  } };
}

export function buildInstanceService(owner: KubernetesInstanceOwner, profile: KubernetesProfile): V1Service {
  return { apiVersion: "v1", kind: "Service", metadata: workloadMetadata(owner, profile, "service"), spec: {
    type: "ClusterIP", selector: instanceSelector(owner),
    ports: [{ name: "instance", port: KUBERNETES_INSTANCE_PORT, targetPort: KUBERNETES_INSTANCE_PORT, protocol: "TCP" }],
  } };
}

export function kubernetesInstanceWebUrl(owner: KubernetesInstanceOwner, profile: KubernetesProfile) {
  return `http://${instanceResourceName(owner, "service")}.${profile.namespace}.svc:${KUBERNETES_INSTANCE_PORT}`;
}

export function buildInstanceSecret(owner: KubernetesInstanceOwner, profile: KubernetesProfile, privateConfig: string): V1Secret {
  return { apiVersion: "v1", kind: "Secret", metadata: workloadMetadata(owner, profile, "private-config"),
    type: "Opaque", data: { "private-config.json": Buffer.from(privateConfig).toString("base64") } };
}

export type KubernetesDeploymentPlan = {
  storageOwner?: ReturnType<typeof kubernetesOwner>;
  context: ExecutorContext; profile: KubernetesProfile; bootstrapImage: string;
  artifact: RuntimeArtifactIdentity; nodeAgentUrl: string; replicas: 0 | 1;
};

export function buildInstanceDeployment(plan: KubernetesDeploymentPlan): V1Deployment {
  const { context, profile, bootstrapImage, artifact, nodeAgentUrl, replicas } = plan;
  const workspace = workspacePlan(context.project);
  const managed = workspace.initialization === "empty";
  const git = workspace.git;
  if (workspace.storage !== "managed" || context.instance.environmentTemplateOrigin) {
    throw Object.assign(new Error("Kubernetes requires a managed or Git workspace and an environment image."), { code: "CAPABILITY_UNAVAILABLE", statusCode: 409 });
  }
  if (!/^https?:\/\/[^/]+\/?$/.test(nodeAgentUrl) || !/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(bootstrapImage)) {
    throw new Error("Kubernetes deployment requires a stable Agent origin and immutable bootstrap image.");
  }
  const owner = kubernetesOwner(context);
  const storageOwner = plan.storageOwner ?? owner;
  const image = context.image.resolvedReference || context.image.requestedReference;
  if (!image) throw new Error("Kubernetes environment image reference is missing.");
  const environment: Record<string, string> = {
    ...context.image.defaultEnv,
    TASK_HANDOFF_CONTROL_MODE: "controlled", TASK_HANDOFF_RUNTIME_KIND: "kubernetes", TASK_HANDOFF_NODE_AGENT_URL: nodeAgentUrl,
    TASK_HANDOFF_CONFIG: "/data/task-handoff/config.json", TASK_HANDOFF_DATA_DIR: "/data/task-handoff",
    TASK_HANDOFF_APP_CATALOG_DIR: "/data/task-handoff/app-catalog", TASK_HANDOFF_APP_SESSION_DIR: "/data/task-handoff/app-sessions",
    TASK_HANDOFF_RUNTIME_DIR: "/data/task-handoff/runtime", TASK_HANDOFF_EVENTS_DIR: "/data/task-handoff/events",
    TASK_HANDOFF_ARTIFACT_DIR: "/data/artifacts", TASK_HANDOFF_LOG_DIR: "/data/logs",
    TASK_HANDOFF_WEB_TOKEN_FILE: storageOwner.instanceId === owner.instanceId ? '/data/task-handoff/web-token' : `/data/task-handoff/web-token-${owner.instanceId}`,
    TASK_HANDOFF_TRIGGERS_DIR: "/data/task-handoff/triggers",
    HOME: "/home/agent", CODEX_HOME: "/home/agent/.codex", CLAUDE_HOME: "/home/agent/.claude",
    TASK_HANDOFF_INSTANCE_ID: context.instance.id, TASK_HANDOFF_INSTANCE_NAME: context.instance.name,
    TASK_HANDOFF_NODE_ID: owner.nodeId, TASK_HANDOFF_RUNTIME_ID: owner.runtimeId,
    TASK_HANDOFF_IMAGE_ID: context.image.id, TASK_HANDOFF_PROJECT_ID: context.project.id,
    TASK_HANDOFF_IMAGE_CAPABILITIES: context.image.capabilities?.join(",") ?? "",
    ...(context.image.tag ? { TASK_HANDOFF_IMAGE_TAG: context.image.tag } : {}),
    ...(git ? { TASK_HANDOFF_PROJECT_SOURCE: JSON.stringify(git) } : {}),
    TASK_HANDOFF_WORKSPACE_POLICY: JSON.stringify({ ...context.project.workspacePolicy, path: "/workspace", mode: managed ? "persistent-volume" : "git-clone" }),
    TASK_HANDOFF_INSTANCE_RUNTIME_ROOT: KUBERNETES_RUNTIME_ROOT,
    TASK_HANDOFF_INSTANCE_LAUNCHER: `${KUBERNETES_RUNTIME_ROOT}/bootstrap/instance-launcher.sh`,
    TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH: `${KUBERNETES_PRIVATE_CONFIG_DIR}/private-config.json`,
    ...(git && context.gitWorkspaceProvisioning && context.gitWorkspaceProvisioning.credentials.some((credential) => credential.retention === "operation-only")
      ? { TASK_HANDOFF_GIT_WORKSPACE_OPERATION_ID: context.gitWorkspaceProvisioning.operationId } : {}),
    TASK_HANDOFF_CHAT_BRIDGES: "none", TASK_HANDOFF_WORKSPACE: "/workspace",
    TASK_HANDOFF_WORKSPACE_MODE: managed ? "persistent-volume" : "git-clone", TASK_HANDOFF_SKIP_WORKSPACE_BOOTSTRAP: "true",
    TASK_HANDOFF_JS_RUNTIME: "node", TASK_HANDOFF_WEB_PORT: String(KUBERNETES_INSTANCE_PORT),
    ...(git ? Object.fromEntries(workspaceGitEnvironmentEntries(git, { legacy: false })) : {}),
    ...(git?.clone?.subdirectory ? { TASK_HANDOFF_WORKSPACE_SUBDIRECTORY: git.clone.subdirectory } : {}),
  };
  const env = Object.entries(environment).map(([name, value]) => ({ name, value }));
  const annotations = {
    [KUBERNETES_OPERATION_ANNOTATION]: String(context.operationIntent?.requestRevision ?? context.instance.stateRevision),
    [KUBERNETES_RELEASE_ANNOTATION]: artifact.sha256,
  };
  return { apiVersion: "apps/v1", kind: "Deployment", metadata: workloadMetadata(owner, profile, "deployment"), spec: {
    replicas, strategy: { type: "Recreate" }, revisionHistoryLimit: 1,
    selector: { matchLabels: instanceSelector(owner) },
    template: { metadata: { labels: instanceSelector(owner), annotations }, spec: {
      serviceAccountName: profile.serviceAccountName, automountServiceAccountToken: false,
      nodeSelector: { ...profile.nodeSelector, "kubernetes.io/arch": profile.architecture, "kubernetes.io/os": "linux" },
      imagePullSecrets: profile.imagePullSecrets.map((name) => ({ name })),
      terminationGracePeriodSeconds: KUBERNETES_TERMINATION_GRACE_PERIOD_SECONDS,
      securityContext: { fsGroup: profile.security.gid, fsGroupChangePolicy: "OnRootMismatch", seccompProfile: { type: "RuntimeDefault" } },
      initContainers: [{ name: "prepare", image: bootstrapImage, imagePullPolicy: "IfNotPresent",
        command: ["node", "/opt/task-handoff/node-agent/dist/kubernetes-init.js"],
        args: ["--version", artifact.version, "--sha256", artifact.sha256, "--uid", String(profile.security.uid), "--gid", String(profile.security.gid)],
        env: [...env.filter(({ name }) => name !== 'TASK_HANDOFF_STORAGE_OWNER_ID'), { name: 'TASK_HANDOFF_STORAGE_OWNER_ID', value: storageOwner.instanceId }],
        securityContext: { runAsUser: 0, runAsGroup: 0 }, resources: profile.resources,
        volumeMounts: [
          { name: "persistent", mountPath: "/mnt/instance" },
          { name: "private", mountPath: KUBERNETES_PRIVATE_CONFIG_DIR, readOnly: true },
          { name: "transient", mountPath: "/run/task-handoff/git-runtime" },
        ],
      }],
      containers: [{ name: "instance", image, imagePullPolicy: "IfNotPresent",
        command: ["bash", `${KUBERNETES_RUNTIME_ROOT}/bootstrap/entrypoint.sh`], args: ["task-handoff", "web"], env,
        securityContext: { runAsUser: 0, runAsGroup: 0 }, resources: profile.resources,
        ports: [{ name: "instance", containerPort: KUBERNETES_INSTANCE_PORT }],
        // TCP establishes readiness without exposing a public unauthenticated
        // health route. Version/manifest/registration are verified separately.
        startupProbe: { tcpSocket: { port: "instance" }, periodSeconds: 2, failureThreshold: 150 },
        readinessProbe: { tcpSocket: { port: "instance" }, periodSeconds: 5, failureThreshold: 3 },
        volumeMounts: [
          ...KUBERNETES_VOLUME_MOUNTS.map((mount) => ({ name: "persistent", ...mount })),
          { name: "private", mountPath: KUBERNETES_PRIVATE_CONFIG_DIR, readOnly: true },
        ],
      }],
      volumes: [
        { name: "persistent", persistentVolumeClaim: { claimName: instanceResourceName(storageOwner, "storage") } },
        { name: "private", secret: { secretName: instanceResourceName(owner, "private-config"), defaultMode: 0o400 } },
        { name: "transient", emptyDir: { medium: "Memory", sizeLimit: "16Mi" } },
      ],
    } },
  } };
}
