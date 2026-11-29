import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import {
  MiniAppAgentCreateInputSchema,
  MiniAppAgentListInputSchema,
  MiniAppAgentUpdateInputSchema,
  type MiniAppAgentToolName,
} from "@task-handoff/protocol/mini-app-agent-tools";
import { MiniAppDebugAccessInputSchema } from "@task-handoff/protocol/mini-app-debug";
import type { NodeAgentRegistrationClient } from "./node-agent-client.ts";
import { agentToolError, requireMiniAppWorkspacePath } from "./agent-tool-workspace.ts";

export class MiniAppAgentToolService {
  private readonly nodeAgent: NodeAgentRegistrationClient;

  constructor(nodeAgent: NodeAgentRegistrationClient) {
    this.nodeAgent = nodeAgent;
  }

  async invoke(session: AiSessionStatus, tool: MiniAppAgentToolName, value: unknown) {
    if (!this.nodeAgent.enabled()) {
      throw agentToolError("MINI_APP_NODE_AGENT_REQUIRED", "Mini app tools require a managed controlled instance.", 409);
    }
    if (tool === "mini_app_list") {
      const input = MiniAppAgentListInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeMiniAppAgentTool(session.id, tool, input);
    }
    if (tool === "mini_app_create") {
      const input = MiniAppAgentCreateInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeMiniAppAgentTool(session.id, tool, {
        ...input,
        projectPath: requireMiniAppWorkspacePath(session, input.projectPath),
      });
    }
    if (tool === "mini_app_debug_access") {
      const input = MiniAppDebugAccessInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeMiniAppAgentTool(session.id, tool, input);
    }
    const input = MiniAppAgentUpdateInputSchema.parse(value ?? {});
    return this.nodeAgent.invokeMiniAppAgentTool(session.id, tool, {
      ...input,
      projectPath: requireMiniAppWorkspacePath(session, input.projectPath),
    });
  }
}
