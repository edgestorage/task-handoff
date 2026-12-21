import { KubernetesObjectApi, PatchStrategy, type KubernetesObject } from "@kubernetes/client-node";
import { assertResourceOwned, KUBERNETES_OWNER_LABEL } from "./ownership.ts";

export function kubernetesStatusCode(error: unknown): number | undefined {
  const candidate = error as { code?: unknown; statusCode?: unknown; response?: { statusCode?: unknown } } | undefined;
  for (const code of [candidate?.code, candidate?.statusCode, candidate?.response?.statusCode]) {
    if (typeof code === "number") return code;
  }
  return undefined;
}

type ObjectClient = Pick<KubernetesObjectApi, "read" | "create" | "patch" | "delete">;
const FIELD_MANAGER = "taskhandoff-node-agent";

/** SDK errors contain complete response bodies, including Secret data. */
export function kubernetesApiError(error: unknown): Error {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string" && code.startsWith("KUBERNETES_")) return error as Error;
  const status = kubernetesStatusCode(error);
  return Object.assign(new Error(status === 409
    ? "Kubernetes resource changed or has conflicting field ownership; retry after resolving the conflict."
    : "Kubernetes API request failed."), {
    code: status === 409 ? "KUBERNETES_API_CONFLICT" : "KUBERNETES_API_ERROR",
    statusCode: status && status >= 400 && status <= 599 ? status : 503,
  });
}

// FieldsV1 is a field-set trie. Union only our own entries, preserving all
// external managers and subresources verbatim; never force another owner.
function unionFields(left: Record<string, any>, right: Record<string, any>): Record<string, any> {
  return Object.fromEntries([...new Set([...Object.keys(left), ...Object.keys(right)])].map((key) => [key,
    key in left && key in right ? unionFields(left[key], right[key]) : (left[key] ?? right[key]),
  ]));
}

function applyManagedFields(current: KubernetesObject) {
  const fields = current.metadata?.managedFields ?? [];
  if (!fields.some((entry) => entry.manager === FIELD_MANAGER && entry.operation === "Update" && !entry.subresource)) return;
  const result: typeof fields = [];
  for (const entry of fields) {
    if (entry.manager !== FIELD_MANAGER || entry.subresource || !["Apply", "Update"].includes(entry.operation ?? "")) {
      result.push(entry); continue;
    }
    const existing = result.find((candidate) => candidate.manager === FIELD_MANAGER && !candidate.subresource
      && candidate.operation === "Apply" && candidate.apiVersion === entry.apiVersion && candidate.fieldsType === entry.fieldsType);
    if (existing) existing.fieldsV1 = unionFields(existing.fieldsV1 ?? {}, entry.fieldsV1 ?? {});
    else result.push({ ...entry, operation: "Apply" });
  }
  return result;
}

/** Only accepts namespace-scoped instance resources built inside this adapter. */
export class KubernetesOwnedResources {
  private readonly api: ObjectClient;
  private readonly namespace: string;

  constructor(api: ObjectClient, namespace: string) {
    this.api = api;
    this.namespace = namespace;
  }

  private assertScope(spec: KubernetesObject) {
    const allowed = { Deployment: "apps/v1", Service: "v1", Secret: "v1", PersistentVolumeClaim: "v1" };
    if (!spec.kind || allowed[spec.kind as keyof typeof allowed] !== spec.apiVersion
      || spec.metadata?.namespace !== this.namespace || !spec.metadata?.name
      || spec.metadata.labels?.[KUBERNETES_OWNER_LABEL] !== "node-agent"
      || !["node-id", "runtime-id", "instance-id", "resource-role"].every((key) => Boolean(spec.metadata?.labels?.[`taskhandoff.com/${key}`]))
      || (spec.metadata.ownerReferences?.length ?? 0) > 0) {
      throw Object.assign(new Error("Kubernetes mutation is outside the workload resource boundary."), {
        code: "KUBERNETES_RESOURCE_SCOPE_INVALID", statusCode: 400,
      });
    }
  }

  async read<T extends KubernetesObject>(spec: T): Promise<T | undefined> {
    this.assertScope(spec);
    try {
      const current = await this.api.read<T>({ ...spec, metadata: { ...spec.metadata, name: spec.metadata!.name! } });
      assertResourceOwned(current, spec);
      return current;
    } catch (error) {
      if (kubernetesStatusCode(error) === 404) return undefined;
      throw kubernetesApiError(error);
    }
  }

  async create<T extends KubernetesObject>(spec: T): Promise<T> {
    this.assertScope(spec);
    try {
      return await this.api.create<T>(spec, undefined, undefined, FIELD_MANAGER);
    } catch (error) {
      throw kubernetesApiError(error);
    }
  }

  async apply<T extends KubernetesObject>(spec: T, beforeWrite?: () => void): Promise<T> {
    this.assertScope(spec);
    const write = async (attempt: number, request: () => Promise<T>) => {
      beforeWrite?.();
      try { return await request(); } catch (error) {
        if (kubernetesStatusCode(error) !== 409 || attempt >= 2) throw kubernetesApiError(error);
        return undefined;
      }
    };
    for (let attempt = 0; ; attempt++) {
      let current = await this.read(spec);
      // Create-only closes the missing-resource race: SSA without a version
      // here could adopt a foreign object created after our 404 response.
      if (!current) {
        const created = await write(attempt, () => this.api.create<T>(spec, undefined, undefined, FIELD_MANAGER));
        if (created) return created;
        continue;
      }
      // POST is necessary for create-only safety, but records an Update
      // manager. Even the same manager name then conflicts with SSA Apply.
      // Promote only our creation field-set under UID/RV guards, including
      // resources created before this fix. Do not drop managedFields (which
      // makes Kubernetes synthesize a before-first-apply owner).
      const managedFields = applyManagedFields(current);
      if (managedFields) {
        const promotion = { apiVersion: spec.apiVersion, kind: spec.kind,
          metadata: { name: spec.metadata!.name, namespace: this.namespace,
            uid: current.metadata!.uid, resourceVersion: current.metadata!.resourceVersion, managedFields },
        } as T;
        current = await write(attempt, () => this.api.patch<T>(promotion, undefined, undefined, undefined, undefined, PatchStrategy.MergePatch));
        if (!current) continue;
        assertResourceOwned(current, spec);
      }
      const guarded = {
        ...spec,
        metadata: { ...spec.metadata, uid: current.metadata!.uid, resourceVersion: current.metadata!.resourceVersion },
      };
      const applied = await write(attempt, () => this.api.patch<T>(guarded, undefined, undefined, FIELD_MANAGER, false, PatchStrategy.ServerSideApply));
      if (applied) return applied;
    }
  }

  async delete(spec: KubernetesObject, expectedUid?: string) {
    this.assertScope(spec);
    for (let attempt = 0; ; attempt++) {
      const current = await this.read(spec);
      if (!current) return;
      if (expectedUid !== undefined && current.metadata?.uid !== expectedUid) {
        throw Object.assign(new Error("The resource was replaced before deletion."), { code: "KUBERNETES_STORAGE_CHANGED", statusCode: 409 });
      }
      try {
        await this.api.delete(spec, undefined, undefined, undefined, undefined, "Foreground", {
          preconditions: { uid: current.metadata!.uid, resourceVersion: current.metadata!.resourceVersion },
          propagationPolicy: "Foreground",
        });
        // Acceptance is not confirmation. The adapter must wait for the watch
        // snapshot to observe absence before completing lifecycle deletion.
        return;
      } catch (error) {
        if (kubernetesStatusCode(error) === 404) return;
        if (kubernetesStatusCode(error) !== 409 || attempt >= 2) throw kubernetesApiError(error);
      }
    }
  }
}
