import { AI_SESSION_AGENT_TOOL_NAMES, ConfigurableAgentToolNameSchema, type AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { BROWSER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/browser-agent-tools";
import { SESSION_TRIGGER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/session-trigger-agent-tools";
import { THCTL_INSTANCE_AGENT_TOOL_NAMES } from "@task-handoff/protocol/thctl-instance-agent-tools";

const SCOPED_AGENT_TOOLS_SUPPORTED = new Set(["codex", "opencode"]);

export function uniqueAgentTools(tools: readonly AiSessionAgentToolName[]): AiSessionAgentToolName[] {
  return [...new Set(tools)];
}

export function supportsScopedAgentToolVisibility(agent: string): boolean {
  return SCOPED_AGENT_TOOLS_SUPPORTED.has(agent);
}

export function fallbackAgentToolSurface(managed = false, enabledTools: readonly AiSessionAgentToolName[] = []): AiSessionAgentToolName[] {
  return AI_SESSION_AGENT_TOOL_NAMES.filter((tool) => managed
    ? !ConfigurableAgentToolNameSchema.safeParse(tool).success || enabledTools.includes(tool)
    : tool !== "send_notification");
}

export function resolveGlobalAgentTools(input: {
  instanceTools: readonly AiSessionAgentToolName[];
  thctlInstanceConnectionsReady: boolean;
  managed?: boolean;
}): AiSessionAgentToolName[] {
  return uniqueAgentTools([
    ...input.instanceTools.filter((tool) => input.thctlInstanceConnectionsReady || tool !== "thctl_instance_connection"),
    ...BROWSER_AGENT_TOOL_NAMES,
    ...(input.managed ? [] : SESSION_TRIGGER_AGENT_TOOL_NAMES),
    ...(!input.managed && input.thctlInstanceConnectionsReady ? THCTL_INSTANCE_AGENT_TOOL_NAMES : []),
  ]);
}
