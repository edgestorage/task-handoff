import { z } from "zod";
import { ThctlInstanceConnectionStateSchema } from "./thctl-instance-connections.ts";

export const THCTL_INSTANCE_AGENT_TOOL_NAMES = [
  "thctl_instance_connection",
] as const;

export const ThctlInstanceAgentToolNameSchema = z.enum(THCTL_INSTANCE_AGENT_TOOL_NAMES);
export type ThctlInstanceAgentToolName = z.infer<typeof ThctlInstanceAgentToolNameSchema>;

const IdSchema = z.string().trim().min(1).max(160);
const TimestampSchema = z.string().datetime();

export const THCTL_INSTANCE_CONNECTION_DESCRIPTION =
  "Request or inspect TaskHandoff Control Plane connections for this controlled instance. The runtime resolves the current AI Session; do not provide a session, control-plane URL, profile, port, or credential. The user approves the connection in any Control Plane approval center; the first decision resolves the request for all Control Planes. Once a connection is granted, run ordinary `thctl` commands in this AI Session's shell; the instance connection is applied automatically and uses the instance's default Control Plane when one is selected. If no default is selected and several Control Planes are connected, ask the user to choose a default in the instance connection panel, or set TASK_HANDOFF_THCTL_CONTROL_PLANE_ID as an explicit one-off override. If a previous approval was denied or expired, call again with retry=true only when the user wants to request a new approval.";

export const THCTL_INSTANCE_AGENT_TOOL_DESCRIPTIONS: Record<ThctlInstanceAgentToolName, string> = {
  thctl_instance_connection: THCTL_INSTANCE_CONNECTION_DESCRIPTION,
};

export const ThctlInstanceConnectionToolInputSchema = z.object({
  retry: z.boolean().optional(),
});

export type ThctlInstanceConnectionToolInput = z.infer<typeof ThctlInstanceConnectionToolInputSchema>;

export const ThctlInstanceConnectionToolConnectionSchema = z.object({
  controlPlaneId: IdSchema,
  displayName: z.string().trim().min(1).max(160),
  state: ThctlInstanceConnectionStateSchema,
  expiresAt: TimestampSchema.optional(),
});

export const ThctlInstanceConnectionToolPendingSchema = z.object({
  requestRef: IdSchema,
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
});

export const ThctlInstanceConnectionToolOutputSchema = z.object({
  status: z.enum(["granted", "pending", "denied", "expired", "cancelled", "unavailable"]),
  requestRef: IdSchema.optional(),
  defaultControlPlaneId: IdSchema.optional(),
  connections: z.array(ThctlInstanceConnectionToolConnectionSchema).max(32),
  pendingRequests: z.array(ThctlInstanceConnectionToolPendingSchema).max(32),
  message: z.string().max(2_000).optional(),
});

export type ThctlInstanceConnectionToolOutput = z.infer<typeof ThctlInstanceConnectionToolOutputSchema>;

export const THCTL_INSTANCE_AGENT_TOOL_SCHEMAS = {
  thctl_instance_connection: {
    input: ThctlInstanceConnectionToolInputSchema,
    output: ThctlInstanceConnectionToolOutputSchema,
  },
} as const;
