import { supportsNodeOpenCodeBriefToolUpdates, supportsRuntimeWorkspace, type InstanceWorkspaceSource } from "@task-handoff/protocol/control-plane";
import type {
  ControlledInstance,
  Node,
  NodeLocalFolder,
  NodeRuntime,
  Project,
  SelectableImage,
} from "@task-handoff/protocol/control-plane";
import { supportsNodeRuntimeOperation, InstanceCreateInputSchema, ProjectSourceSchema, projectSourceWithoutGitCredential, supportsNodeAiSessionFileAttachmentLimit, supportsNodeAiSessionNextInputSuggestion, supportsNodeAiSessionNextInputSuggestionModelSelection, supportsNodeAiSessionNextInputSuggestionReasoningEffort, supportsNodeCodexManagedSettings, supportsNodeGitCredentialRuntimeBroker, supportsNodeGitWorkspaceProvisioning, supportsNodeManagedGitCredentialRegistry } from "@task-handoff/protocol/control-plane";
import { resolveGitCredential, type GitCredentialRetention, type GitWorkspaceProvisioningInput } from "@task-handoff/protocol/managed-git-credentials";
import type { ControlPlaneNodeAgentGateway } from "../nodes/gateway.ts";
import { now } from "../application/helpers.ts";
import { publicInstanceWithAccess } from "../public-records.ts";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import type { ControlPlaneGitCredentialService } from "../git-credentials/service.ts";
import type { PreparedModelAssignment } from "../models/service.ts";

type ControlledInstanceCreatorOptions = {
  gateway: ControlPlaneNodeAgentGateway;
  defaultNodeId: () => string | undefined;
  requireProject: (id: string) => Project;
  requireNode: (id: string) => Node;
  requireRuntime: (nodeId: string, runtimeId: string) => Promise<NodeRuntime>;
  requireLocalFolder: (node: Node, folderId: string) => Promise<NodeLocalFolder>;
  resolveImageSelection: (selection: { imageId: string; tag?: string }) => SelectableImage;
  prepareModels: (
    node: Node,
    selection: { modelEntityIds?: string[]; codexModelHash?: string | null; claudeModelHash?: string | null; opencodeModelHash?: string | null },
  ) => Promise<PreparedModelAssignment>;
  gitCredentials: ControlPlaneGitCredentialService;
};

export class ControlledInstanceCreator {
  private readonly options: ControlledInstanceCreatorOptions;

  constructor(options: ControlledInstanceCreatorOptions) {
    this.options = options;
  }

  targetNodeId(input: unknown) {
    const parsedInput = InstanceCreateInputSchema.parse(input);
    const project = parsedInput.projectId ? this.options.requireProject(parsedInput.projectId) : undefined;
    const nodeId = parsedInput.nodeId || project?.defaultNodeId || this.options.defaultNodeId();
    if (!nodeId) {
      throw publicError("At least one node connection is required before creating an instance.", 400, "NODE_REQUIRED");
    }
    return nodeId;
  }

  async create(input: unknown) {
    const parsedInput = InstanceCreateInputSchema.parse(input);
    const project = parsedInput.projectId ? this.options.requireProject(parsedInput.projectId) : undefined;
    const runtimeId = parsedInput.runtimeId || "runtime_local_docker";
    const nodeId = this.targetNodeId(parsedInput);
    const node = this.options.requireNode(nodeId);
    const agent = node.capabilities.agent;
    const agentCapabilities = agent && typeof agent === "object" && !Array.isArray(agent)
      ? (agent as Record<string, unknown>).capabilities
      : undefined;
    if (parsedInput.config?.openCodeBriefToolUpdates !== undefined && !supportsNodeOpenCodeBriefToolUpdates(agentCapabilities)) {
      throw publicError("This node does not support OpenCode tool updates.", 409, "OPENCODE_BRIEF_TOOL_UPDATES_UNSUPPORTED");
    }
    if (parsedInput.config?.aiSessionMaxFileAttachmentBytes !== undefined) {
      if (!supportsNodeAiSessionFileAttachmentLimit(agentCapabilities)) {
        // Compatibility for v0.0.21: older node agents reject the additive instance config field.
        throw publicError("This node does not support managed AI session file attachment limits.", 409, "AI_SESSION_FILE_ATTACHMENT_LIMIT_UNSUPPORTED");
      }
    }
    if (parsedInput.config?.codexSettings !== undefined && !supportsNodeCodexManagedSettings(agentCapabilities)) {
      // Compatibility for v0.0.28: older node agents reject the additive Codex settings field.
      throw publicError("This node does not support managed Codex settings.", 409, "CODEX_MANAGED_SETTINGS_UNSUPPORTED");
    }
    if ((parsedInput.config?.aiSessionNextInputSuggestionEnabled !== undefined
      || parsedInput.config?.aiSessionNextInputSuggestionReasoningEffort !== undefined)
      && !supportsNodeAiSessionNextInputSuggestion(agentCapabilities)) {
      throw publicError("This node does not support next-input suggestions.", 409, "AI_SESSION_NEXT_INPUT_SUGGESTION_UNSUPPORTED");
    }
    if (parsedInput.config?.aiSessionNextInputSuggestionReasoningEffort !== undefined
      && !supportsNodeAiSessionNextInputSuggestionReasoningEffort(agentCapabilities)) {
      throw publicError("This node does not support next-input suggestion reasoning modes.", 409, "AI_SESSION_NEXT_INPUT_SUGGESTION_REASONING_EFFORT_UNSUPPORTED");
    }
    if (parsedInput.config?.aiSessionNextInputSuggestionModelSelection !== undefined
      && !supportsNodeAiSessionNextInputSuggestionModelSelection(agentCapabilities)) {
      throw publicError("This node does not support a custom next-input suggestion model.", 409, "AI_SESSION_NEXT_INPUT_SUGGESTION_MODEL_SELECTION_UNSUPPORTED");
    }
    const runtime = await this.options.requireRuntime(node.id, runtimeId);
    if (!supportsNodeRuntimeOperation(agentCapabilities, runtime, 'create')) throw publicError('This runtime does not allow creating instances.', 409, 'CAPABILITY_UNAVAILABLE');
    const requestedSource = parsedInput.source ?? project?.source;
    if (requestedSource && !supportsRuntimeWorkspace(runtime, requestedSource.type)) {
      throw publicError(`Runtime ${runtime.name} does not support ${requestedSource.type} workspaces.`, 409, "CAPABILITY_UNAVAILABLE");
    }
    const requiresImage = runtime.capabilities.requiresImage ?? runtime.type !== "local";
    const environmentSource = parsedInput.environmentSource
      || (parsedInput.imageSelection ? { type: "image" as const, imageSelection: parsedInput.imageSelection } : undefined)
      || (requiresImage && project?.defaultImageSelection ? { type: "image" as const, imageSelection: project.defaultImageSelection } : undefined);
    if (environmentSource?.type === "template" && runtime.type !== "docker") {
      throw publicError(`Runtime ${runtime.name} does not support environment templates.`, 409, "ENVIRONMENT_TEMPLATE_RUNTIME_UNSUPPORTED");
    }
    const imageSelection = environmentSource?.type === "image" ? environmentSource.imageSelection : undefined;
    const imageOption = imageSelection ? this.options.resolveImageSelection(imageSelection) : undefined;
    const environmentTemplate = environmentSource?.type === "template"
      ? await this.options.gateway.getEnvironmentTemplate(node, environmentSource.environmentTemplateId)
      : undefined;
    if (environmentTemplate && environmentTemplate.status !== "ready") {
      throw publicError(`Environment template ${environmentTemplate.id} is ${environmentTemplate.status}.`, 409, "ENVIRONMENT_TEMPLATE_NOT_READY");
    }
    if (environmentTemplate && environmentTemplate.nodeId !== node.id) {
      throw publicError(`Environment template ${environmentTemplate.id} belongs to node ${environmentTemplate.nodeId}.`, 409, "ENVIRONMENT_TEMPLATE_NODE_MISMATCH");
    }
    if (requiresImage && !imageOption && !environmentTemplate) {
      throw publicError(`Runtime ${runtime.name} requires an image.`, 400, "RUNTIME_IMAGE_REQUIRED");
    }

    const source = await this.resolveSource({
      node,
      runtime,
      project,
      source: parsedInput.source,
      sourceSnapshot: parsedInput.sourceSnapshot,
      imageOption,
    });
    const instanceId = parsedInput.id || createId("inst");
    const gitProvisioning = await this.prepareGitProvisioning({
      instanceId,
      runtime,
      source: source.configured,
      retention: parsedInput.gitCredentialRetention,
      agentCapabilities,
    });
    const preparedModels = await this.options.prepareModels(node, parsedInput.modelSelection || {});
    const { codexSettings, ...initialConfig } = parsedInput.config || {};
    const imageSnapshot = imageOption ? createImageSnapshot(imageOption) : undefined;
    const retainedPayload = gitProvisioning?.retention === "instance-retained"
      ? gitProvisioning.input.credentials[0].payload
      : undefined;
    let instance: ControlledInstance;
    let assigned: ControlledInstance | undefined;
    let retainedPayloadMayBeDeployed = false;
    let retainedAuthorized = false;
    try {
      const createInput = {
        id: instanceId,
        name: parsedInput.name,
        runtimeId,
        ...(environmentSource ? { environmentSource } : {}),
        ...(imageOption && imageSnapshot ? {
          image: imageSnapshot,
        } : {}),
        projectId: project?.id,
        source: source.value,
        sourceSnapshot: source.snapshot,
        ...(parsedInput.config ? { config: initialConfig } : {}),
        modelSelection: {},
        ...(gitProvisioning?.retention === "operation-only" ? { gitWorkspaceProvisioning: gitProvisioning.input } : {}),
      };
      try {
        instance = await this.options.gateway.createInstance(node, createInput);
      } catch (createError) {
        const status = (createError as { statusCode?: number } | null)?.statusCode;
        if (status && status >= 400 && status < 500 && status !== 408) throw createError;
        throw Object.assign(publicError(`Creation of ${instanceId} could not be confirmed. Check the node before retrying.`, 502, "INSTANCE_CREATE_UNCONFIRMED"), { cause: createError });
      }
      if (instance.id !== instanceId) throw publicError(`Node did not confirm instance ${instanceId}.`, 502, "INSTANCE_CREATE_UNCONFIRMED");
      assigned = instance;
      if (gitProvisioning?.retention === "operation-only") {
        await this.options.gitCredentials.rememberOperationProvisioning(gitProvisioning.input);
      }
      if (gitProvisioning?.retention === "instance-retained") {
        // Creation never clones the workspace. Deploy retained material only after
        // the caller-assigned instance id is confirmed, before an explicit start.
        retainedPayloadMayBeDeployed = true;
        await this.options.gateway.deployGitCredential(node, retainedPayload!);
        await this.options.gitCredentials.authorize(instance.id, gitProvisioning.credentialId);
        retainedAuthorized = true;
        await this.options.gateway.replaceGitCredentialAuthorizations(node, this.options.gitCredentials.desiredAuthorizationSet(instance.id));
        await this.options.gitCredentials.markAssignmentStatus(
          instance.id,
          gitProvisioning.credentialId,
          "synced",
        );
      }
      assigned = (await this.options.gateway.assignInstanceModels(node, instance.id, preparedModels)).instance;
      if (codexSettings !== undefined) {
        assigned = await this.options.gateway.updateInstance(node, instance.id, {
          config: { codexSettings },
        });
      }
    } catch (error) {
      let retainedAuthorizationCleanupFailure: unknown;
      if (retainedAuthorized && gitProvisioning?.retention === "instance-retained") {
        await this.options.gitCredentials.revoke(instanceId, gitProvisioning.credentialId);
        try {
          await this.options.gateway.replaceGitCredentialAuthorizations(node, this.options.gitCredentials.desiredAuthorizationSet(instanceId));
        } catch (cleanupError) {
          retainedAuthorizationCleanupFailure = cleanupError;
        }
      }
      let compensated = false;
      let compensationFailure: unknown;
      if (assigned) {
        try {
          const result = await this.options.gateway.deleteInstance(node, instanceId, { deleteVolumes: true });
          compensated = result.completed;
          if (!result.completed) compensationFailure = new Error(`Instance ${instanceId} deletion requires retry.`);
        } catch (compensationError) {
          if (isNotFound(compensationError)) compensated = true;
          else compensationFailure = compensationError;
        }
      }
      let retainedPayloadCleanupFailure: unknown;
      if (retainedPayloadMayBeDeployed && retainedPayload) {
        try {
          await this.options.gateway.removeGitCredential(node, retainedPayload.credential.id);
        } catch (cleanupError) {
          retainedPayloadCleanupFailure = cleanupError;
        }
      }
      if (compensated && gitProvisioning?.retention === "operation-only") {
        await this.options.gitCredentials.forgetOperationProvisioning(instanceId);
      }
      if (compensationFailure || retainedAuthorizationCleanupFailure || retainedPayloadCleanupFailure) {
        const failure = publicError(
          `Instance ${instanceId} creation failed and node cleanup could not be confirmed.`,
          502,
          "INSTANCE_CREATE_COMPENSATION_REQUIRED",
        );
        Object.assign(failure, {
          cause: error,
          compensationError: compensationFailure,
          retainedAuthorizationCleanupError: retainedAuthorizationCleanupFailure,
          retainedPayloadCleanupError: retainedPayloadCleanupFailure,
        });
        throw failure;
      }
      throw error;
    }

    if (!assigned) throw publicError("Instance creation did not return an instance.", 502, "INSTANCE_CREATE_FAILED");

    let startOutcome: { status: "not-requested" | "started" | "failed"; error?: { code: string; message: string } } = {
      status: "not-requested",
    };
    if (parsedInput.start) {
      try {
        const startResult = await this.options.gateway.startInstance(
          node,
          assigned.id,
          gitProvisioning?.retention === "operation-only" ? { gitWorkspaceProvisioning: gitProvisioning.input } : {},
        );
        assigned = startResult.instance;
        if (gitProvisioning?.retention === "operation-only" && startResult.gitWorkspaceProvisioningOperationId === gitProvisioning.input.operationId) {
          await this.options.gitCredentials.forgetOperationProvisioning(assigned.id);
        }
        startOutcome = { status: "started" };
      } catch (error) {
        startOutcome = { status: "failed", error: publicOperationError(error, "INSTANCE_START_FAILED") };
        assigned = await this.options.gateway.listInstances(node)
          .then((instances) => instances.find((candidate) => candidate.id === assigned.id) || assigned)
          .catch(() => assigned);
      }
    }
    return {
      ...publicInstanceWithAccess(assigned, node),
      registrationToken: assigned.registrationToken,
      startOutcome,
    };
  }

  private async prepareGitProvisioning(input: {
    instanceId: string;
    runtime: NodeRuntime;
    source: InstanceWorkspaceSource;
    retention?: GitCredentialRetention;
    agentCapabilities: unknown;
  }): Promise<{ credentialId: string; retention: GitCredentialRetention; input: GitWorkspaceProvisioningInput } | undefined> {
    if (input.source.type === "local-folder" || input.source.type === "managed") {
      if (input.retention) throw publicError("Git credential retention requires a Git source.", 400, "GIT_CREDENTIAL_SOURCE_REQUIRED");
      return undefined;
    }
    if (input.source.auth.type === "none") {
      if (input.retention) throw publicError("The Git Repository does not have a credential to retain.", 409, "GIT_REPOSITORY_CREDENTIAL_NOT_CONFIGURED");
      return undefined;
    }
    const credentialId = input.source.auth.secretId;
    if (!credentialId) throw publicError("The Git Repository credential reference is missing.", 409, "GIT_REPOSITORY_CREDENTIAL_REQUIRED");
    const retention = input.retention || "operation-only";
    if (!supportsNodeManagedGitCredentialRegistry(input.agentCapabilities) || !supportsNodeGitCredentialRuntimeBroker(input.agentCapabilities)) {
      throw publicError("The selected node does not support managed Git credentials.", 409, "GIT_CREDENTIAL_NODE_UNSUPPORTED");
    }
    if (!supportsNodeGitWorkspaceProvisioning(input.agentCapabilities, input.runtime.type)) {
      throw publicError(`Runtime ${input.runtime.name} does not support managed Git workspace provisioning.`, 409, "GIT_CREDENTIAL_PROVISIONING_UNSUPPORTED");
    }
    const payload = await this.options.gitCredentials.payload(credentialId);
    if (payload.credential.kind !== input.source.auth.type) {
      throw publicError("The Git Repository auth type does not match its credential.", 409, "GIT_REPOSITORY_CREDENTIAL_KIND_MISMATCH");
    }
    const result = resolveGitCredential(input.source.url, [{
      id: payload.credential.id,
      kind: payload.credential.kind,
      scope: payload.credential.scope,
      status: payload.credential.status,
      pinnedKnownHosts: payload.secret.kind === "ssh-key" && Boolean(payload.secret.pinnedKnownHosts.trim()),
    }]);
    if (result.status !== "unique" || result.credential.id !== credentialId) {
      throw publicError(`The Git Repository credential does not uniquely authorize its remote (${result.status}).`, 409, `GIT_REPOSITORY_CREDENTIAL_${result.status.replace(/-/g, "_").toUpperCase()}`);
    }
    return {
      credentialId,
      retention,
      input: {
        operationId: createId("gitop"),
        instanceId: input.instanceId,
        remoteUrl: input.source.url,
        ref: input.source.ref,
        clone: input.source.clone,
        credentials: [{ operationId: createId("gitcredop"), retention, payload }],
      },
    };
  }

  private async resolveSource(input: {
    node: Node;
    runtime: NodeRuntime;
    project?: Project;
    source?: InstanceWorkspaceSource;
    sourceSnapshot?: Record<string, unknown>;
    imageOption?: SelectableImage;
  }) {
    let source = input.source || input.project?.source;
    if (source?.type === "managed") return { value: source, configured: source, snapshot: {} };
    let snapshot: Record<string, unknown> = sourceSnapshotWithoutGitCredential(input.sourceSnapshot || (input.project ? {
      ...input.project,
      source: projectSourceWithoutGitCredential(input.project.source),
    } as unknown as Record<string, unknown> : {}));
    if (!source) throw publicError("Instance source is required.", 400, "INSTANCE_SOURCE_REQUIRED");
    if (input.runtime.type === "local" && source.type !== "local-folder") {
      throw publicError("Localhost runtime currently supports local folder sources only.", 400, "LOCAL_RUNTIME_REQUIRES_LOCAL_FOLDER");
    }
    if (source.type !== "local-folder") return { value: projectSourceWithoutGitCredential(source), configured: source, snapshot };
    const sourcePath = source.path;
    if (source.ownerNodeId && source.ownerNodeId !== input.node.id) {
      throw publicError(
        `Local folder ${source.path} belongs to node ${source.ownerNodeId}, not ${input.node.id}.`,
        400,
        "LOCAL_FOLDER_REQUIRES_OWNER_NODE",
      );
    }
    const folder = source.localFolderId
      ? await this.options.requireLocalFolder(input.node, source.localFolderId)
      : (await this.options.gateway.listLocalFolders(input.node)).find((candidate) => candidate.path === sourcePath)
        || await this.options.gateway.createLocalFolder(input.node, {
          name: typeof snapshot.name === "string" ? snapshot.name : "Local folder",
          path: sourcePath,
          defaultImageSelection: input.imageOption
            ? { imageId: input.imageOption.id, tag: input.imageOption.tag }
            : undefined,
        });
    // Keep the node-side identifier out of the request. A cloud-relay Control
    // Plane projects response records onto its local node ID, but the target
    // Node Agent still validates ownership against its own machine identity.
    source = { type: "local-folder", localFolderId: folder.id, path: folder.path };
    snapshot = folder as unknown as Record<string, unknown>;
    return { value: source, configured: source, snapshot };
  }
}

function isNotFound(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const record = error as { statusCode?: unknown; code?: unknown };
  return record.statusCode === 404 || record.code === "CONTROLLED_INSTANCE_NOT_FOUND";
}

function sourceSnapshotWithoutGitCredential(snapshot: Record<string, unknown>) {
  const parsedSource = ProjectSourceSchema.safeParse(snapshot.source);
  if (!parsedSource.success) return snapshot;
  return { ...snapshot, source: projectSourceWithoutGitCredential(parsedSource.data) };
}

function createImageSnapshot(image: SelectableImage) {
  const timestamp = now();
  return {
    id: image.id,
    origin: image.origin,
    name: image.name,
    description: image.description,
    localizedDescriptions: image.localizedDescriptions,
    cover: image.cover,
    repository: image.repository,
    tag: image.tag,
    requestedReference: image.reference,
    resolvedDigest: image.digest,
    resolvedReference: image.digest ? `${image.repository}@${image.digest}` : undefined,
    downloadSizeBytes: image.downloadSizeBytes,
    pullPolicy: "if-not-present" as const,
    capabilities: image.capabilities,
    optionalApps: image.optionalApps,
    defaultEnv: image.defaultEnv,
    labels: image.labels,
    market: image.market,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function publicOperationError(error: unknown, fallbackCode: string) {
  const source = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : {};
  return {
    code: typeof source.code === "string" && source.code.trim() ? source.code : fallbackCode,
    // 与协议 InstanceCreateStartOutcomeSchema.error.message 的 max(2048) 对齐，
    // 保证服务端生成的 wire 始终能被客户端解析。
    message: (typeof source.message === "string" && source.message.trim() ? source.message : String(error)).slice(0, 2048),
  };
}

function publicError(message: string, statusCode: number, code: string) {
  return Object.assign(new Error(message), { statusCode, code });
}
