import { z } from "zod";
import { AI_SESSION_ATTACHMENT_RETENTION_MAX_DAYS, AI_SESSION_HISTORY_MAX_LIMIT, AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES, AiSessionEntityModelSelectionSchema, AiSessionNextInputSuggestionReasoningEffortSchema, AiSessionPermissionModeSchema } from "@task-handoff/protocol/ai-sessions";
import { GitWorkspaceProvisioningInputSchema } from "@task-handoff/protocol/managed-git-credentials";
import {
  ControlledInstanceSchema,
  BuiltInAgentToolSettingsPatchSchema,
  CodexInstanceSettingsSchema,
  EnvironmentSourceSchema,
  ImageSelectionSchema,
  InstanceImageSnapshotSchema,
  InstanceFileAccessScopeSchema,
  InstanceWorkspaceSourceSchema,
} from "@task-handoff/protocol/control-plane";

export const ProxyRequestSchema = z
  .object({
    path: z.string().trim().min(1).max(2048),
    method: z.string().trim().min(1).max(20).default("GET"),
    headers: z.record(z.string(), z.string()).default({}),
    body: z.string().optional(),
    bodyBase64: z.string().optional(),
  });

export const CreateLocalFolderSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    name: z.string().trim().max(160),
    path: z.string().trim().min(1).max(4096),
    // Compatibility for v0.0.21 control planes; new clients do not associate local folders with images.
    defaultImageSelection: ImageSelectionSchema.optional(),
    labels: z.record(z.string(), z.string()).default({}),
  });

export const UpdateLocalFolderSchema = z
  .object({
    name: z.string().trim().max(160),
  });

export const FolderTreeQuerySchema = z
  .object({
    path: z.string().trim().min(1).max(4096).optional(),
    depth: z.coerce.number().int().min(0).max(1).default(0),
  });

export const CreateNodeInstanceSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    name: z.string().trim().min(1).max(160).optional(),
    runtimeId: z.string().trim().min(1).max(120),
    imageSelection: ImageSelectionSchema.optional(),
    environmentSource: EnvironmentSourceSchema.optional(),
    projectId: z.string().trim().min(1).max(120).optional(),
    image: InstanceImageSnapshotSchema.optional(),
    source: InstanceWorkspaceSourceSchema,
    sourceSnapshot: z.record(z.string(), z.unknown()).default({}),
    config: z.object({
      autoImportAgentConfigs: z.boolean().optional(),
      codexConfigEnabled: z.boolean().optional(),
      codexHomeMode: z.enum(["default", "taskhandoff"]).optional(),
      defaultCodexPermissionMode: AiSessionPermissionModeSchema.optional(),
      codexSettings: CodexInstanceSettingsSchema.optional(),
      openCodeBriefToolUpdates: z.boolean().optional(),
      aiSessionHistoryLimit: z.number().int().min(1).max(AI_SESSION_HISTORY_MAX_LIMIT).optional(),
      aiSessionAttachmentRetentionDays: z.number().int().min(0).max(AI_SESSION_ATTACHMENT_RETENTION_MAX_DAYS).optional(),
      aiSessionMaxFileAttachmentBytes: z.number().int().positive().max(AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES).optional(),
      aiSessionNextInputSuggestionEnabled: z.boolean().optional(),
      aiSessionNextInputSuggestionReasoningEffort: AiSessionNextInputSuggestionReasoningEffortSchema.optional(),
      aiSessionNextInputSuggestionModelSelection: AiSessionEntityModelSelectionSchema.optional(),
      fileAccessScope: InstanceFileAccessScopeSchema.optional(),
    }).optional(),
    modelSelection: ControlledInstanceSchema.shape.modelSelection,
    gitWorkspaceProvisioning: GitWorkspaceProvisioningInputSchema.optional(),
  })
  .superRefine((input, context) => {
    if (input.environmentSource && input.imageSelection) {
      context.addIssue({ code: "custom", path: ["environmentSource"], message: "environmentSource and imageSelection are mutually exclusive." });
    }
    if (input.environmentSource?.type === "template" && input.image) {
      context.addIssue({ code: "custom", path: ["image"], message: "Template environment source is resolved by the node-agent and cannot include an image snapshot." });
    }
    if (input.source.type === "managed" && (input.projectId || Object.keys(input.sourceSnapshot).length)) {
      context.addIssue({ code: "custom", path: ["source"], message: "Managed workspaces cannot specify a project or source snapshot." });
    }
    if (input.gitWorkspaceProvisioning && (input.source.type === "local-folder" || input.source.type === "managed")) {
      context.addIssue({ code: "custom", path: ["gitWorkspaceProvisioning"], message: "Git provisioning requires a Git source." });
    }
  });

export const UpdateNodeInstanceSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    primaryFolderId: ControlledInstanceSchema.shape.id.nullable().optional(),
    config: z.object({
      autoImportAgentConfigs: z.boolean().optional(),
      codexConfigEnabled: z.boolean().optional(),
      codexHomeMode: z.enum(["default", "taskhandoff"]).optional(),
      defaultCodexPermissionMode: AiSessionPermissionModeSchema.optional(),
      codexSettings: CodexInstanceSettingsSchema.optional(),
      openCodeBriefToolUpdates: z.boolean().optional(),
      ...BuiltInAgentToolSettingsPatchSchema.shape,
      aiSessionHistoryLimit: z.number().int().min(1).max(AI_SESSION_HISTORY_MAX_LIMIT).optional(),
      aiSessionAttachmentRetentionDays: z.number().int().min(0).max(AI_SESSION_ATTACHMENT_RETENTION_MAX_DAYS).optional(),
      aiSessionMaxFileAttachmentBytes: z.number().int().positive().max(AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES).optional(),
      aiSessionNextInputSuggestionEnabled: z.boolean().optional(),
      aiSessionNextInputSuggestionReasoningEffort: AiSessionNextInputSuggestionReasoningEffortSchema.optional(),
      aiSessionNextInputSuggestionModelSelection: AiSessionEntityModelSelectionSchema.nullable().optional(),
      fileAccessScope: InstanceFileAccessScopeSchema.optional(),
    }).optional(),
    modelSelection: ControlledInstanceSchema.shape.modelSelection.optional(),
  });

export const CreateNodeRuntimeSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    name: z.string().trim().min(1).max(160),
    type: z.enum(["docker", "kubernetes", "local"]),
    status: z.enum(["unknown", "online", "offline", "degraded"]).default("unknown"),
    accessStrategy: z.enum(["node-proxy", "direct-port", "kubernetes-ingress", "kubernetes-port-forward"]).optional(),
    capabilities: z.record(z.string(), z.unknown()).default({}),
    labels: z.record(z.string(), z.string()).default({}),
  });

export const UpdateNodeRuntimeSchema = CreateNodeRuntimeSchema.omit({ id: true }).partial();
