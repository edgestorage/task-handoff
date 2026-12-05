import { z } from "zod";

const RouteIdSchema = z.string().trim().min(1);

export const IdParamsSchema = z.object({
  id: RouteIdSchema,
}).strict();

export const InstanceThctlConnectionRequestParamsSchema = z.object({
  id: RouteIdSchema,
  requestRef: RouteIdSchema,
}).strict();

export const InstanceThctlConnectionRevokeParamsSchema = z.object({
  id: RouteIdSchema,
  controlPlaneId: RouteIdSchema,
}).strict();

export const NodeRemoteKeyParamsSchema = z.object({
  id: RouteIdSchema,
  keyId: RouteIdSchema,
}).strict();

export const NodeControlPlaneConnectionParamsSchema = z.object({
  id: RouteIdSchema,
  connectionId: RouteIdSchema,
}).strict();

export const NodeRuntimeParamsSchema = z.object({
  id: RouteIdSchema,
  runtimeId: RouteIdSchema,
}).strict();

export const NodeLocalFolderParamsSchema = z.object({
  id: RouteIdSchema,
  folderId: RouteIdSchema,
}).strict();

export const InstanceSessionParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
}).strict();

export const InstanceSessionTurnParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  turnId: RouteIdSchema,
}).strict();

export const InstanceSessionSideChatParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  sideChatId: RouteIdSchema,
}).strict();

export const InstanceSessionAttachmentParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  messageId: RouteIdSchema,
  attachmentId: RouteIdSchema,
}).strict();

export const InstanceSessionQueueParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  queueId: RouteIdSchema,
}).strict();

export const TriggerConfigParamsSchema = z.object({
  configHash: RouteIdSchema,
}).strict();

export const InstanceTriggerConfigParamsSchema = z.object({
  id: RouteIdSchema,
  configHash: RouteIdSchema,
}).strict();

export const InstanceSessionTriggerConfigParamsSchema = z.object({
  id: RouteIdSchema,
  sessionId: RouteIdSchema,
  configHash: RouteIdSchema,
}).strict();

export const NodeFolderTreeQuerySchema = z.object({
  path: z.string().optional(),
  depth: z.coerce.number().int().min(0).max(32).optional(),
}).strict();
