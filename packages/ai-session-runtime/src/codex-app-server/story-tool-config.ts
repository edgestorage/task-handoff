import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";

export function codexThreadConfig(reasoningEffort?: string, storyAgentTools?: AiSessionAgentToolName[]): Record<string, unknown> {
  return {
    ...(reasoningEffort ? { model_reasoning_effort: reasoningEffort } : {}),
    ...(storyAgentTools ? {
      "mcp_servers.task_handoff.enabled": storyAgentTools.length > 0,
      ...(storyAgentTools.length > 0
        ? { "mcp_servers.task_handoff.enabled_tools": storyAgentTools }
        : {}),
    } : {}),
  };
}
