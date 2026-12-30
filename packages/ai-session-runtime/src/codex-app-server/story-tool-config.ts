import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { isThMiniAppAgentToolName, thAppMcpToolName } from "@task-handoff/protocol/th-mini-app-agent-tools";

export function codexThreadConfig(reasoningEffort?: string, storyAgentTools?: AiSessionAgentToolName[], directTaskHandoff = false): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  if (reasoningEffort) config.model_reasoning_effort = reasoningEffort;
  if (!storyAgentTools) return config;
  const groups: Record<"task_handoff" | "th_app", string[]> = { task_handoff: [], th_app: [] };
  for (const tool of storyAgentTools) {
    if (isThMiniAppAgentToolName(tool)) groups.th_app.push(thAppMcpToolName(tool));
    else groups.task_handoff.push(tool);
  }
  for (const [server, tools] of Object.entries(groups)) {
    const prefix = `mcp_servers.${server}`;
    config[`${prefix}.enabled`] = tools.length > 0;
    if (!tools.length) continue;
    config[`${prefix}.enabled_tools`] = tools;
  }
  if (directTaskHandoff && groups.task_handoff.length) {
    config["mcp_servers.task_handoff.omit_tools_from"] = ["deferred", "code_mode"];
  }
  return config;
}
