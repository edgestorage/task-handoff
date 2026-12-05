import { z } from "zod";
import { UpdateChannelSchema } from "./control-plane.ts";

export const NODE_AGENT_UPDATE_COMMITTED_EVENT = "node-agent.update.committed";
export const NodeAgentUpdateCommittedSchema = z.object({
  jobId: z.string().min(1),
}).strip();

export const NODE_AGENT_RELEASE_OBSERVED_EVENT = "node-agent.release.observed";
export const NodeAgentReleaseObservedSchema = z.object({ channel: UpdateChannelSchema }).strip();

export const NodeAgentReleaseObservationSchema = z.object({
  channel: UpdateChannelSchema,
  packageName: z.string().min(1),
  installation: z.literal("desktop").optional(),
  status: z.enum(["available", "current", "unknown", "error", "unsupported"]),
  currentVersion: z.string().optional(),
  availableVersion: z.string().optional(),
  observedAt: z.iso.datetime(),
}).strip();

export type NodeAgentReleaseObservation = z.infer<typeof NodeAgentReleaseObservationSchema>;
