import fs from "node:fs";
import { z } from "zod";

const dnsLabel = z.string().min(1).max(63).regex(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/);
const dnsSubdomain = z.string().min(1).max(253).refine((value) => value.split(".").every((part) => dnsLabel.safeParse(part).success));
// Kubernetes Quantity wire syntax. Positivity is required for storage/resources;
// the apiserver additionally validates resource-specific precision and limits.
const quantity = z.string().regex(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+|[numkMGTPE]|[KMGTPE]i)?$/)
  .refine((value) => Number.parseFloat(value) > 0);
const resources = z.object({ cpu: quantity.optional(), memory: quantity.optional() }).strip();

/** Private deployment configuration, never part of a runtime/API wire model. */
export const KubernetesProfileSchema = z.object({
  version: z.literal(1),
  namespace: dnsLabel,
  architecture: z.enum(["amd64", "arm64"]),
  serviceAccountName: dnsSubdomain,
  storage: z.object({ storageClassName: dnsSubdomain, capacity: quantity }).strip(),
  resources: z.object({ requests: resources, limits: resources }).strip(),
  nodeSelector: z.record(z.string().min(1), z.string()).default({}),
  imagePullSecrets: z.array(dnsSubdomain).default([]),
  security: z.object({
    // Supported images use the agent user and retain sudo. Do not claim the
    // workload can use Restricted's no-new-privileges setting.
    podSecurity: z.literal("baseline"),
    uid: z.number().int().positive(),
    gid: z.number().int().positive(),
  }).strip(),
}).strip().superRefine((profile, context) => {
  const selected = profile.nodeSelector["kubernetes.io/arch"];
  if (selected !== undefined && selected !== profile.architecture) {
    context.addIssue({ code: "custom", path: ["nodeSelector", "kubernetes.io/arch"], message: "Node selector conflicts with the profile architecture." });
  }
});
export type KubernetesProfile = z.infer<typeof KubernetesProfileSchema>;

export function resolveKubernetesDeploymentProfile(input: unknown, namespace: string, storedProfile: unknown, platform: string, arch: string) {
  const configured = z.object({ architecture: KubernetesProfileSchema.shape.architecture.optional() }).passthrough().parse(input);
  const agentArchitecture = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : undefined;
  if (platform !== "linux" || !agentArchitecture || (configured.architecture && configured.architecture !== agentArchitecture)) {
    throw new Error("The Node Agent architecture does not match the Kubernetes deployment profile.");
  }
  // A multi-platform Agent can move between workers. Existing workloads keep
  // the architecture selected when their profile was first persisted.
  const saved = storedProfile === undefined ? undefined : KubernetesProfileSchema.parse(storedProfile);
  return parseKubernetesProfile({ ...configured, architecture: configured.architecture ?? saved?.architecture ?? agentArchitecture }, namespace);
}

export function kubernetesRuntimeEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED === "1";
}

export function parseKubernetesProfile(input: unknown, systemNamespace: string): KubernetesProfile {
  const profile = KubernetesProfileSchema.parse(input);
  if (profile.namespace === systemNamespace) {
    throw Object.assign(new Error("Node Agent and workloads must use separate namespaces."), {
      code: "KUBERNETES_PROFILE_INVALID", statusCode: 400,
    });
  }
  return profile;
}

export function assertKubernetesProfileCompatible(previous: KubernetesProfile, next: KubernetesProfile) {
  if (previous.namespace !== next.namespace || previous.architecture !== next.architecture
    || previous.storage.storageClassName !== next.storage.storageClassName
    || previous.storage.capacity !== next.storage.capacity
    || previous.security.uid !== next.security.uid || previous.security.gid !== next.security.gid
    || previous.serviceAccountName !== next.serviceAccountName) {
    throw Object.assign(new Error("Kubernetes profile changes require an explicit storage/identity migration and backup."), {
      code: "KUBERNETES_PROFILE_MIGRATION_REQUIRED", statusCode: 409,
    });
  }
}

export function loadKubernetesDeploymentConfig(storedProfile: unknown, env: NodeJS.ProcessEnv = process.env) {
  const file = env.TASK_HANDOFF_KUBERNETES_PROFILE_PATH;
  if (!file) return undefined;
  const namespace = env.TASK_HANDOFF_POD_NAMESPACE;
  const name = env.TASK_HANDOFF_POD_NAME;
  const uid = env.TASK_HANDOFF_POD_UID;
  const nodeAgentUrl = env.TASK_HANDOFF_NODE_AGENT_CONTAINER_URL;
  if (!namespace || !name || !uid || !nodeAgentUrl) throw new Error("Kubernetes deployment is missing its Downward API identity or stable Agent Service origin.");
  const parsed = new URL(nodeAgentUrl);
  if (parsed.protocol !== "http:" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error("Kubernetes Agent Service origin is invalid.");
  return { profile: resolveKubernetesDeploymentProfile(JSON.parse(fs.readFileSync(file, "utf8")), namespace, storedProfile, process.platform, process.arch),
    pod: { namespace, name, uid }, nodeAgentUrl: parsed.origin };
}
