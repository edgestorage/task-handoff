import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";

export function codexThreadConfig(reasoningEffort?: string, storyAgentTools?: AiSessionAgentToolName[], directStoryMcp = false): Record<string, unknown> {
  return {
    ...(reasoningEffort ? { model_reasoning_effort: reasoningEffort } : {}),
    ...(storyAgentTools ? {
      "mcp_servers.task_handoff.enabled": storyAgentTools.length > 0,
      ...(storyAgentTools.length > 0
        ? {
          "mcp_servers.task_handoff.enabled_tools": storyAgentTools,
          ...(directStoryMcp ? { "mcp_servers.task_handoff.omit_tools_from": ["deferred", "code_mode"] } : {}),
        }
        : {}),
    } : {}),
  };
}
