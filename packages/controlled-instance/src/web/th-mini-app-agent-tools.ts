import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import {
  ThMiniAppAgentCreateInputSchema,
  ThMiniAppAgentListInputSchema,
  ThMiniAppAgentUpdateInputSchema,
  type ThMiniAppAgentToolName,
} from "@task-handoff/protocol/th-mini-app-agent-tools";
import { TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER, ThMiniAppDebugAccessInputSchema } from "@task-handoff/protocol/th-mini-app-debug";
import type { NodeAgentRegistrationClient } from "./node-agent-client.ts";
import { agentToolError, requireThMiniAppWorkspacePath } from "./agent-tool-workspace.ts";

export class ThMiniAppAgentToolService {
  private readonly nodeAgent: NodeAgentRegistrationClient;

  constructor(nodeAgent: NodeAgentRegistrationClient) {
    this.nodeAgent = nodeAgent;
  }

  async invoke(session: AiSessionStatus, tool: ThMiniAppAgentToolName, value: unknown) {
    if (!this.nodeAgent.enabled()) {
      throw agentToolError("TH_MINI_APP_NODE_AGENT_REQUIRED", "TH Mini App tools require a managed controlled instance.", 409);
    }
    if (tool === "th_mini_app_list") {
      const input = ThMiniAppAgentListInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, input);
    }
    if (tool === "th_mini_app_create") {
      const input = ThMiniAppAgentCreateInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, {
        ...input,
        projectPath: requireThMiniAppWorkspacePath(session, input.projectPath),
      });
    }
    if (tool === "th_mini_app_debug_access") {
      const input = ThMiniAppDebugAccessInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeThMiniAppAgentTool(
        session.id,
        tool,
        input,
        session.lastMessageControlPlaneId
          ? { [TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER]: session.lastMessageControlPlaneId }
          : undefined,
      );
    }
    const input = ThMiniAppAgentUpdateInputSchema.parse(value ?? {});
    return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, {
      ...input,
      projectPath: requireThMiniAppWorkspacePath(session, input.projectPath),
    });
  }
}
