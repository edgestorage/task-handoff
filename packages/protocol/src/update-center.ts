import { z } from "zod";
import { UpdateChannelSchema } from "./control-plane.ts";

export const UPDATE_CENTER_TOPIC = "update-center";
export const UPDATE_CENTER_DISABLED = "UPDATE_CENTER_DISABLED";
export const NODE_UPDATE_CENTER_EVENT = "node.update-center.changed";
export const INSTANCE_UPDATE_CENTER_EVENT = "instance.update-center.changed";

export const updateCenterNodeKey = (nodeId: string) => JSON.stringify(["node", nodeId]);
export const updateCenterAppKey = (instanceId: string, appId: string) => JSON.stringify(["app", instanceId, appId]);

const identity = z.string().min(1);
const revision = z.number().int().nonnegative();

export const UpdateCenterTargetSchema = z.object({
  id: identity,
  kind: z.enum(["server", "node", "app"]),
  nodeId: identity,
  instanceId: identity.optional(),
  appId: identity.optional(),
  name: z.string(),
  owner: z.string().optional(),
  currentVersion: z.string().optional(),
  availableVersion: z.string().optional(),
  channel: UpdateChannelSchema.optional(),
  status: z.enum(["available", "current", "unknown", "error", "unsupported", "offline"]),
  canUpdate: z.boolean(),
  observedAt: z.string().optional(),
  task: z.object({
    id: identity,
    state: z.enum(["active", "succeeded", "failed", "partial"]),
    phase: z.string(),
    percent: z.number().min(0).max(100).optional(),
    message: z.string().optional(),
  }).strip().optional(),
}).strip();

export const UpdateCenterCursorSchema = z.object({ streamId: identity, revision }).strip();
export const UpdateCenterSummarySchema = UpdateCenterCursorSchema.extend({
  channel: UpdateChannelSchema,
  available: revision,
  active: revision,
  // Advances only when a new available target/version is discovered. Older
  // control planes omit it; clients must keep the notification visible.
  availabilityRevision: revision.optional(),
  firstActive: UpdateCenterTargetSchema.optional(),
  canCheck: z.boolean(),
}).strip();

export const UpdateCenterPageSchema = UpdateCenterCursorSchema.extend({
  items: z.array(UpdateCenterTargetSchema),
  next: identity.optional(),
  focused: UpdateCenterTargetSchema.optional(),
}).strip();

export const UpdateCenterDeltaSchema = z.discriminatedUnion("kind", [
  UpdateCenterCursorSchema.extend({ kind: z.literal("reset") }).strip(),
  UpdateCenterCursorSchema.extend({
    kind: z.literal("changes"),
    summary: UpdateCenterSummarySchema,
    items: z.array(UpdateCenterTargetSchema),
    removed: z.array(identity),
  }).strip(),
]);

export const UpdateCenterChangedSchema = z.object({ streamId: identity, targetId: identity, revision }).strip();

export type UpdateCenterTarget = z.infer<typeof UpdateCenterTargetSchema>;
export type UpdateCenterCursor = z.infer<typeof UpdateCenterCursorSchema>;
export type UpdateCenterPage = z.infer<typeof UpdateCenterPageSchema>;
export type UpdateCenterDelta = z.infer<typeof UpdateCenterDeltaSchema>;
export type UpdateCenterSummary = z.infer<typeof UpdateCenterSummarySchema>;
