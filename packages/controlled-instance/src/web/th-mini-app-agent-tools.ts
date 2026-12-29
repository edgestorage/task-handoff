import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import {
  ThMiniAppAgentCreateInputSchema,
  ThMiniAppAgentRevisionInputSchema,
  ThMiniAppAgentListInputSchema,
  ThMiniAppAgentUpdateInputSchema,
  type ThMiniAppAgentToolName,
} from "@task-handoff/protocol/th-mini-app-agent-tools";
import { TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER, ThMiniAppDebugAccessInputSchema } from "@task-handoff/protocol/th-mini-app-debug";
import {
  ThMiniAppAgentCallInputSchema,
  ThMiniAppAgentCloseInputSchema,
  ThMiniAppAgentDescribeInputSchema,
  ThMiniAppAgentPresentInputSchema,
} from "@task-handoff/protocol/th-mini-app-widget";
import type { NodeAgentRegistrationClient } from "./node-agent-client.ts";
import { agentToolError, requireThMiniAppWorkspacePath } from "./agent-tool-workspace.ts";

export class ThMiniAppAgentToolService {
  private readonly nodeAgent: NodeAgentRegistrationClient;

  constructor(nodeAgent: NodeAgentRegistrationClient) {
    this.nodeAgent = nodeAgent;
  }

  async invoke(session: AiSessionStatus, tool: ThMiniAppAgentToolName, value: unknown, signal?: AbortSignal) {
    if (!this.nodeAgent.enabled()) {
      throw agentToolError("TH_MINI_APP_NODE_AGENT_REQUIRED", "TH Mini App tools require a managed controlled instance.", 409);
    }
    if (tool === "th_mini_app_list") {
      const input = ThMiniAppAgentListInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, input, { signal });
    }
    if (tool === "th_mini_app_save" || tool === "th_mini_app_fork" || tool === "th_mini_app_checkout") {
      const input = ThMiniAppAgentRevisionInputSchema.parse(value);
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, {
        ...input,
        ...(tool === "th_mini_app_checkout" ? { workspace: requireThMiniAppWorkspacePath(session, ".") } : {}),
      }, { signal });
    }
    if (tool === "th_mini_app_create") {
      const input = ThMiniAppAgentCreateInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, {
        ...input,
        projectPath: requireThMiniAppWorkspacePath(session, input.projectPath),
      }, { signal });
    }
    if (tool === "th_mini_app_describe") {
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, ThMiniAppAgentDescribeInputSchema.parse(value ?? {}), { signal });
    }
    if (tool === "th_mini_app_present") {
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, ThMiniAppAgentPresentInputSchema.parse(value ?? {}), { signal });
    }
    if (tool === "th_mini_app_call") {
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, ThMiniAppAgentCallInputSchema.parse(value ?? {}), { signal });
    }
    if (tool === "th_mini_app_close") {
      return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, ThMiniAppAgentCloseInputSchema.parse(value ?? {}), { signal });
    }
    if (tool === "th_mini_app_debug_access") {
      const input = ThMiniAppDebugAccessInputSchema.parse(value ?? {});
      return this.nodeAgent.invokeThMiniAppAgentTool(
        session.id,
        tool,
        input,
        {
          signal,
          ...(session.lastMessageControlPlaneId
            ? { headers: { [TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER]: session.lastMessageControlPlaneId } }
            : {}),
        },
      );
    }
    const input = ThMiniAppAgentUpdateInputSchema.parse(value ?? {});
    return this.nodeAgent.invokeThMiniAppAgentTool(session.id, tool, {
      ...input,
      projectPath: requireThMiniAppWorkspacePath(session, input.projectPath),
    }, { signal });
  }
}
