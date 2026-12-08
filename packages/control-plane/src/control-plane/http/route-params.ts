import { z } from "zod";

const RouteIdSchema = z.string().trim().min(1);

export const IdParamsSchema = z.object({
  id: RouteIdSchema,
});

export const InstanceThctlConnectionRequestParamsSchema = z.object({
  id: RouteIdSchema,
  requestRef: RouteIdSchema,
});

export const InstanceThctlConnectionRevokeParamsSchema = z.object({
  id: RouteIdSchema,
  controlPlaneId: RouteIdSchema,
});

export const NodeRemoteKeyParamsSchema = z.object({
  id: RouteIdSchema,
  keyId: RouteIdSchema,
});

export const NodeControlPlaneConnectionParamsSchema = z.object({
  id: RouteIdSchema,
  connectionId: RouteIdSchema,
});

export const NodeRuntimeParamsSchema = z.object({
  id: RouteIdSchema,
  runtimeId: RouteIdSchema,
});

export const NodeLocalFolderParamsSchema = z.object({
  id: RouteIdSchema,
  folderId: RouteIdSchema,
});

export const InstanceSessionParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
});

export const InstanceSessionTurnParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  turnId: RouteIdSchema,
});

export const InstanceSessionSideChatParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  sideChatId: RouteIdSchema,
});

export const InstanceSessionAttachmentParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  messageId: RouteIdSchema,
  attachmentId: RouteIdSchema,
});

export const InstanceSessionQueueParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  queueId: RouteIdSchema,
});

export const TriggerConfigParamsSchema = z.object({
  configHash: RouteIdSchema,
});

export const TriggerTemplateParamsSchema = z.object({
  templateId: RouteIdSchema,
});

export const InstanceTriggerConfigParamsSchema = z.object({
  id: RouteIdSchema,
  configHash: RouteIdSchema,
});

export const InstanceSessionTriggerConfigParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  configHash: RouteIdSchema,
});

export const InstanceSessionTriggerParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  triggerRef: RouteIdSchema,
});

export const InstanceSessionSessionTriggerParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  sessionTriggerId: RouteIdSchema,
});

export const NodeFolderTreeQuerySchema = z.object({
  path: z.string().optional(),
  depth: z.coerce.number().int().min(0).max(32).optional(),
});
