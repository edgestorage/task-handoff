import { AI_SESSION_AGENT_TOOL_NAMES, type AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { BROWSER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/browser-agent-tools";
import { NOTIFICATION_AGENT_TOOL_NAMES } from "@task-handoff/protocol/notification-agent-tools";
import { SESSION_TRIGGER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/session-trigger-agent-tools";
import { THCTL_INSTANCE_AGENT_TOOL_NAMES } from "@task-handoff/protocol/thctl-instance-agent-tools";

const SCOPED_AGENT_TOOLS_SUPPORTED = new Set(["codex", "opencode"]);

export function uniqueAgentTools(tools: readonly AiSessionAgentToolName[]): AiSessionAgentToolName[] {
  return [...new Set(tools)];
}

export function supportsScopedAgentToolVisibility(agent: string): boolean {
  return SCOPED_AGENT_TOOLS_SUPPORTED.has(agent);
}

export function fallbackAgentToolSurface(managed = false): AiSessionAgentToolName[] {
  return AI_SESSION_AGENT_TOOL_NAMES.filter((tool) => managed || tool !== "send_notification");
}

export function resolveGlobalAgentTools(input: {
  thMiniAppTools: readonly AiSessionAgentToolName[];
  thctlInstanceConnectionsReady: boolean;
  managed?: boolean;
}): AiSessionAgentToolName[] {
  return uniqueAgentTools([
    ...input.thMiniAppTools,
    ...(input.managed ? NOTIFICATION_AGENT_TOOL_NAMES : []),
    ...BROWSER_AGENT_TOOL_NAMES,
    ...SESSION_TRIGGER_AGENT_TOOL_NAMES,
    ...(input.thctlInstanceConnectionsReady ? THCTL_INSTANCE_AGENT_TOOL_NAMES : []),
  ]);
}
