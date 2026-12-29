import { z } from "zod";
import { NOTIFICATION_AGENT_TOOL_NAMES, NotificationAgentToolNameSchema } from "./notification-agent-tools.ts";
import { AGENT_INVOCATION_TOOL_NAMES, AgentInvocationToolNameSchema } from "./agent-invocation-tools.ts";
import { BROWSER_AGENT_TOOL_NAMES, BrowserAgentToolNameSchema } from "./browser-agent-tools.ts";
import { TH_MINI_APP_AGENT_TOOL_NAMES, ThMiniAppAgentToolNameSchema } from "./th-mini-app-agent-tools.ts";
import { STORY_AGENT_TOOL_NAMES, StoryAgentToolNameSchema } from "./story-agent-tools.ts";
import { THCTL_INSTANCE_AGENT_TOOL_NAMES, ThctlInstanceAgentToolNameSchema } from "./thctl-instance-agent-tools.ts";
import { SESSION_TRIGGER_AGENT_TOOL_NAMES, SessionTriggerAgentToolNameSchema } from "./session-trigger-agent-tools.ts";

export const AI_SESSION_AGENT_TOOL_NAMES = [
  ...STORY_AGENT_TOOL_NAMES,
  ...TH_MINI_APP_AGENT_TOOL_NAMES,
  ...AGENT_INVOCATION_TOOL_NAMES,
  ...BROWSER_AGENT_TOOL_NAMES,
  ...SESSION_TRIGGER_AGENT_TOOL_NAMES,
  ...THCTL_INSTANCE_AGENT_TOOL_NAMES,
  ...NOTIFICATION_AGENT_TOOL_NAMES,
] as const;

export const AiSessionAgentToolNameSchema = z.union([
  StoryAgentToolNameSchema,
  ThMiniAppAgentToolNameSchema,
  AgentInvocationToolNameSchema,
  BrowserAgentToolNameSchema,
  SessionTriggerAgentToolNameSchema,
  ThctlInstanceAgentToolNameSchema,
  NotificationAgentToolNameSchema,
]);
export type AiSessionAgentToolName = z.infer<typeof AiSessionAgentToolNameSchema>;

export const ConfigurableAgentToolNameSchema = z.union([
  SessionTriggerAgentToolNameSchema,
  ThMiniAppAgentToolNameSchema,
  NotificationAgentToolNameSchema,
  ThctlInstanceAgentToolNameSchema,
]);
export const InstanceAgentToolResolutionSchema = z.object({
  enabledTools: z.array(ConfigurableAgentToolNameSchema),
});

export function sanitizeInstanceAgentToolResolution(input: unknown) {
  const { enabledTools } = z.object({ enabledTools: z.array(z.string()) }).parse(input);
  return InstanceAgentToolResolutionSchema.parse({
    enabledTools: [...new Set(enabledTools)].filter((name) => ConfigurableAgentToolNameSchema.safeParse(name).success),
  });
}

export function aiSessionAgentToolNames(input: {
  enabledTools: readonly string[];
  agentInvocation?: { enabledTools?: readonly string[] };
}): AiSessionAgentToolName[] {
  const names = [...input.enabledTools, ...(input.agentInvocation?.enabledTools ?? [])];
  return [...new Set(names)].filter((name): name is AiSessionAgentToolName => (
    AiSessionAgentToolNameSchema.safeParse(name).success
  ));
}
