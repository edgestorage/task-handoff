import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import { z } from "zod";
import { AiSessionAgentToolNameSchema, ConfigurableAgentToolNameSchema, type AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { NOTIFICATION_AGENT_TOOL_DESCRIPTIONS, SendNotificationInputSchema, SendNotificationResultSchema } from "@task-handoff/protocol/notification-agent-tools";
import type { StoryAgentToolService } from "./story-tools.ts";
import type { ThMiniAppAgentToolService } from "./th-mini-app-agent-tools.ts";
import {
  STORY_AGENT_TOOL_DESCRIPTIONS,
  STORY_AGENT_TOOL_NAMES,
  STORY_AGENT_TOOL_SCHEMAS,
  type StoryAgentToolName,
} from "@task-handoff/protocol/story-agent-tools";
import {
  TH_MINI_APP_AGENT_READ_ONLY_TOOLS,
  TH_MINI_APP_AGENT_TOOL_DESCRIPTIONS,
  TH_MINI_APP_AGENT_TOOL_NAMES,
  TH_MINI_APP_AGENT_TOOL_SCHEMAS,
  isThMiniAppAgentToolName,
  thAppMcpToolName,
} from "@task-handoff/protocol/th-mini-app-agent-tools";
import {
  AGENT_INVOCATION_TOOL_DESCRIPTION,
  AGENT_INVOCATION_TOOL_SCHEMA,
} from "@task-handoff/protocol/agent-invocation-tools";
import { BROWSER_AGENT_TOOL_DESCRIPTIONS, BROWSER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/browser-agent-tools";
import { EmbeddedBrowserCdpAccessResultSchema, type EmbeddedBrowserCdpAccessResult } from "@task-handoff/protocol/embedded-browser-control";
import {
  THCTL_INSTANCE_AGENT_TOOL_DESCRIPTIONS,
  THCTL_INSTANCE_AGENT_TOOL_NAMES,
  THCTL_INSTANCE_AGENT_TOOL_SCHEMAS,
} from "@task-handoff/protocol/thctl-instance-agent-tools";
import type { ThctlInstanceAgentTools } from "./thctl-instance-agent-tools.ts";
import {
  SESSION_TRIGGER_AGENT_READ_ONLY_TOOLS,
  SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS,
  SESSION_TRIGGER_AGENT_TOOL_NAMES,
  SESSION_TRIGGER_AGENT_TOOL_SCHEMAS,
  SessionTriggerAgentToolNameSchema,
} from "@task-handoff/protocol/session-trigger-agent-tools";
import type { SessionTriggerAgentToolService } from "./session-trigger-agent-tools.ts";

const taskHandoffMcpInstructions = (enabledTools: readonly AiSessionAgentToolName[]) => [
  "Use only the tools granted to this Session. The runtime supplies caller identity. Respect approval requests.",
  "Story tools manage documents, inspect related Sessions and request human decisions. Run a preset Action once or schedule recurring runs with story_set_automation. Use agent_run for a delegated result.",
  enabledTools.includes("set_session_trigger") && "Use set_session_trigger to resume this Session after an event or a wait of unknown duration. Prefer events over polling. Continue independent work or end the turn while waiting.",
  enabledTools.includes("thctl_instance_connection")
    ? "Use browser_cdp_access for the embedded browser and thctl_instance_connection for Control Plane access."
    : "Use browser_cdp_access for the embedded browser.",
].filter(Boolean).join("\n\n");

const TH_MINI_APP_MCP_INSTRUCTIONS = "TH Apps (TH应用) are interactive apps on this TaskHandoff instance. No Story is required. Use list to find an app, describe to inspect its tools and input schemas, then call to run a declared tool. Use present to show a Widget in this AI Session without running a tool, and close to dismiss it. Use create with a project containing thapp.json. Previews are temporary by default. Set retention to saved or use save to keep an app. Use fork for independent customizations. To edit a managed app, use checkout, edit the project, then use update with the current revision. Use debug_access for Electron debugging when available.";

const InvocationSchema = z.object({
  provider: z.literal("opencode"),
  providerSessionId: z.string().min(1).max(240),
  tool: AiSessionAgentToolNameSchema,
  arguments: z.unknown().optional(),
  callId: z.string().trim().min(1).max(240).optional(),
});

const STORY_AGENT_READ_ONLY_TOOLS = new Set<StoryAgentToolName>([
  "story_list_content",
  "story_list_actions",
  "story_list_automations",
  "story_list_automation_runs",
  "story_list_ai_sessions",
  "story_get_ai_session",
  "story_get_ai_session_turn",
]);

type StoryAgentToolBridgeOptions = {
  resolveInstanceTools: () => Promise<AiSessionAgentToolName[]>;
  service: StoryAgentToolService;
  thMiniAppService: ThMiniAppAgentToolService;
  thMiniAppDebugEnabled?: boolean;
  resolveSession(provider: "codex" | "opencode", providerSessionId: string): AiSessionStatus | undefined;
  endpoint: string;
  pluginPath?: string;
  token?: string;
  issueBrowserCdpAccess?: (session: AiSessionStatus) => Promise<EmbeddedBrowserCdpAccessResult>;
  thctlInstanceTools?: ThctlInstanceAgentTools;
  sessionTriggerTools?: SessionTriggerAgentToolService;
};

// MCP tool output schemas must be a single object shape. The strict union is
// still enforced by EmbeddedBrowserCdpAccessResultSchema before responding.
const BrowserCdpAccessToolOutputSchema = z.object({
  status: z.enum(["granted", "pending", "denied", "expired"]),
  httpEndpoint: z.string().optional(),
  token: z.string().optional(),
  expiresAt: z.string().optional(),
  expiresInSeconds: z.number().int().nonnegative().optional(),
  protocolVersion: z.string().optional(),
  requestRef: z.string().optional(),
  message: z.string().optional(),
}).strip();

function sameToken(actual: string | undefined, expected: string) {
  if (!actual) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && crypto.timingSafeEqual(actualBytes, expectedBytes);
}

function bearerToken(request: FastifyRequest) {
  return request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
}

function errorDetails(error: unknown) {
  return {
    code: typeof error === "object" && error && "code" in error ? String(error.code) : "STORY_TOOL_FAILED",
    message: error instanceof Error ? error.message : String(error),
    statusCode: error instanceof z.ZodError
      ? 400
      : typeof error === "object" && error && "statusCode" in error && Number.isInteger(error.statusCode)
      ? Number(error.statusCode)
      : 500,
  };
}

function invocationRequestId(provider: "codex" | "opencode", providerSessionId: string, callId?: string) {
  const identity = callId || crypto.randomUUID();
  return `agent_tool_${crypto.createHash("sha256").update(JSON.stringify([provider, providerSessionId, identity])).digest("hex")}`;
}

export class StoryAgentToolBridge {
  readonly token: string;
  private readonly options: StoryAgentToolBridgeOptions;

  constructor(options: StoryAgentToolBridgeOptions) {
    this.options = options;
    this.token = options.token || crypto.randomBytes(32).toString("base64url");
  }

  runtimeEnvironment() {
    return {
      TASK_HANDOFF_AGENT_TOOLS_ENDPOINT: this.options.endpoint,
      TASK_HANDOFF_AGENT_TOOLS_TOKEN: this.token,
    };
  }

  openCodeRuntimeEnvironment() {
    return {
      ...this.runtimeEnvironment(),
      ...(this.options.pluginPath ? { TASK_HANDOFF_OPENCODE_STORY_PLUGIN: this.options.pluginPath } : {}),
      ...(this.options.thctlInstanceTools ? { TASK_HANDOFF_THCTL_INSTANCE_CONNECTIONS_ENABLED: "1" } : {}),
    };
  }

  register(app: FastifyInstance) {
    const authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
      if (!sameToken(bearerToken(request), this.token)) {
        return reply.code(403).send({ error: { code: "AGENT_TOOL_FORBIDDEN", message: "Agent tool token is required." } });
      }
    };

    app.post("/api/internal/agent-tools/invoke", {
      config: { taskHandoffAuth: "public" },
      preHandler: authenticate,
      bodyLimit: 256 * 1024,
    }, async (request, reply) => {
      try {
        const input = InvocationSchema.parse(request.body || {});
        const session = this.options.resolveSession(input.provider, input.providerSessionId);
        if (!session) throw Object.assign(new Error("AI Session was not found for the Story tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
        if (ConfigurableAgentToolNameSchema.safeParse(input.tool).success && !(await this.options.resolveInstanceTools()).includes(input.tool)) {
          throw Object.assign(new Error("Agent tool is disabled for this instance."), { code: "AGENT_TOOL_DISABLED", statusCode: 403 });
        }
        if (input.tool === "send_notification") {
          return { data: await this.notify(session, input.provider, input.providerSessionId, input.callId, input.arguments) };
        }
        const sessionTriggerTool = SessionTriggerAgentToolNameSchema.safeParse(input.tool);
        const data = sessionTriggerTool.success
          ? await this.sessionTriggerTools().invoke(
            session,
            sessionTriggerTool.data,
            input.arguments,
            invocationRequestId(input.provider, input.providerSessionId, input.callId),
          )
          : input.tool === "agent_run"
          ? await this.options.service.invokeAgentRun(
            session,
            input.arguments,
            invocationRequestId(input.provider, input.providerSessionId, input.callId),
          )
          : input.tool === "browser_cdp_access"
            ? await this.browserCdpAccess(session)
            : input.tool === "thctl_instance_connection"
              ? THCTL_INSTANCE_AGENT_TOOL_SCHEMAS.thctl_instance_connection.output.parse(
                await this.thctlInstanceTools().connection(
                  session.id,
                  THCTL_INSTANCE_AGENT_TOOL_SCHEMAS.thctl_instance_connection.input.parse(input.arguments ?? {}),
                  request.signal,
                ),
              )
              : isThMiniAppAgentToolName(input.tool)
                ? await this.options.thMiniAppService.invoke(session, input.tool, input.arguments, request.signal)
                : await this.options.service.invoke(session, input.tool, input.arguments);
        return { data };
      } catch (error) {
        const details = errorDetails(error);
        return reply.code(details.statusCode).send({ error: { code: details.code, message: details.message } });
      }
    });

    const mcpOptions = {
      config: { taskHandoffAuth: "public" as const },
      preHandler: authenticate,
      bodyLimit: 256 * 1024,
    };
    app.route({
      ...mcpOptions,
      method: ["GET", "POST", "DELETE"],
      url: "/api/internal/agent-tools/mcp",
      handler: async (request, reply) => this.handleMcpRequest(this.createMcpServer(await this.options.resolveInstanceTools()), request, reply),
    });
    app.route({
      ...mcpOptions,
      method: ["GET", "POST", "DELETE"],
      url: "/api/internal/agent-tools/th-app/mcp",
      handler: async (request, reply) => this.handleMcpRequest(this.createMiniAppMcpServer(await this.options.resolveInstanceTools()), request, reply),
    });
  }

  private async handleMcpRequest(server: McpServer, request: FastifyRequest, reply: FastifyReply) {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    reply.hijack();
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      if (!reply.raw.headersSent) {
        const details = errorDetails(error);
        reply.raw.writeHead(details.statusCode, { "content-type": "application/json" });
        reply.raw.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: details.message }, id: null }));
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    } finally {
      await transport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
    return reply;
  }

  private createMiniAppMcpServer(enabledTools: AiSessionAgentToolName[]) {
    const server = new McpServer({ name: "th-app", version: "1.0.0" }, {
      instructions: enabledTools.some(isThMiniAppAgentToolName) ? TH_MINI_APP_MCP_INSTRUCTIONS : undefined,
    });
    for (const name of TH_MINI_APP_AGENT_TOOL_NAMES) {
      if (name === "th_mini_app_debug_access" && !this.options.thMiniAppDebugEnabled) continue;
      const tool = server.registerTool(thAppMcpToolName(name), {
        description: TH_MINI_APP_AGENT_TOOL_DESCRIPTIONS[name],
        inputSchema: TH_MINI_APP_AGENT_TOOL_SCHEMAS[name].input as z.ZodObject,
        outputSchema: TH_MINI_APP_AGENT_TOOL_SCHEMAS[name].output as z.ZodObject,
        ...(TH_MINI_APP_AGENT_READ_ONLY_TOOLS.has(name) ? { annotations: { readOnlyHint: true } } : {}),
      }, async (args, extra) => {
        const threadId = typeof extra._meta?.threadId === "string" ? extra._meta.threadId : undefined;
        if (!threadId) throw Object.assign(new Error("Codex did not provide a thread identity for the TH App tool call."), { code: "AI_SESSION_IDENTITY_REQUIRED", statusCode: 400 });
        const session = this.options.resolveSession("codex", threadId);
        if (!session) throw Object.assign(new Error("AI Session was not found for the TH App tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
        const result = TH_MINI_APP_AGENT_TOOL_SCHEMAS[name].output.parse(await this.options.thMiniAppService.invoke(session, name, args, extra.signal));
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      });
      if (!enabledTools.includes(name)) tool.disable();
    }
    return server;
  }

  private createMcpServer(enabledTools: AiSessionAgentToolName[]) {
    const server = new McpServer({ name: "task-handoff", version: "1.0.0" }, {
      instructions: taskHandoffMcpInstructions(enabledTools),
    });
    const invoke = async (tool: StoryAgentToolName, args: unknown, extra: { _meta?: Record<string, unknown>; signal: AbortSignal }) => {
      const threadId = typeof extra._meta?.threadId === "string" ? extra._meta.threadId : undefined;
      if (!threadId) throw Object.assign(new Error("Codex did not provide a thread identity for the Story tool call."), { code: "AI_SESSION_IDENTITY_REQUIRED", statusCode: 400 });
      const session = this.options.resolveSession("codex", threadId);
      if (!session) throw Object.assign(new Error("AI Session was not found for the Story tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      const result = STORY_AGENT_TOOL_SCHEMAS[tool].output.parse(await this.options.service.invoke(session, tool, args, extra.signal));
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    };
    for (const name of STORY_AGENT_TOOL_NAMES) {
      server.registerTool(name, {
        description: STORY_AGENT_TOOL_DESCRIPTIONS[name],
        inputSchema: STORY_AGENT_TOOL_SCHEMAS[name].input as z.ZodObject,
        outputSchema: STORY_AGENT_TOOL_SCHEMAS[name].output as z.ZodObject,
        ...(STORY_AGENT_READ_ONLY_TOOLS.has(name) ? { annotations: { readOnlyHint: true } } : {}),
      }, (args, extra) => invoke(name, args, extra));
    }
    for (const name of BROWSER_AGENT_TOOL_NAMES) {
      server.registerTool(name, {
        description: BROWSER_AGENT_TOOL_DESCRIPTIONS[name],
        inputSchema: z.object({}),
        outputSchema: BrowserCdpAccessToolOutputSchema,
      }, async (_args, extra) => {
        const threadId = typeof extra._meta?.threadId === "string" ? extra._meta.threadId : undefined;
        if (!threadId) throw Object.assign(new Error("Codex did not provide a thread identity for the Browser tool call."), { code: "AI_SESSION_IDENTITY_REQUIRED", statusCode: 400 });
        const session = this.options.resolveSession("codex", threadId);
        if (!session) throw Object.assign(new Error("AI Session was not found for the Browser tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
        const result = await this.browserCdpAccess(session);
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      });
    }
    if (this.options.sessionTriggerTools) {
      for (const name of SESSION_TRIGGER_AGENT_TOOL_NAMES) {
        const tool = server.registerTool(name, {
          description: SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS[name],
          inputSchema: SESSION_TRIGGER_AGENT_TOOL_SCHEMAS[name].input,
          outputSchema: SESSION_TRIGGER_AGENT_TOOL_SCHEMAS[name].output,
          ...(SESSION_TRIGGER_AGENT_READ_ONLY_TOOLS.has(name) ? { annotations: { readOnlyHint: true } } : {}),
        }, async (args, extra) => {
          const threadId = typeof extra._meta?.threadId === "string" ? extra._meta.threadId : undefined;
          if (!threadId) throw Object.assign(new Error("Codex did not provide a thread identity for the Session trigger tool call."), { code: "AI_SESSION_IDENTITY_REQUIRED", statusCode: 400 });
          const session = this.options.resolveSession("codex", threadId);
          if (!session) throw Object.assign(new Error("AI Session was not found for the Session trigger tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
          const callId = [extra._meta?.toolCallId, extra._meta?.callId].find((value): value is string => typeof value === "string" && value.length > 0);
          const result = SESSION_TRIGGER_AGENT_TOOL_SCHEMAS[name].output.parse(
            await this.sessionTriggerTools().invoke(
              session,
              name,
              args,
              invocationRequestId("codex", threadId, callId),
            ),
          );
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
        });
        if (!enabledTools.includes(name)) tool.disable();
      }
    }
    if (this.options.thctlInstanceTools) {
      for (const name of THCTL_INSTANCE_AGENT_TOOL_NAMES) {
        if (!enabledTools.includes(name)) continue;
        server.registerTool(name, {
          description: THCTL_INSTANCE_AGENT_TOOL_DESCRIPTIONS[name],
          inputSchema: THCTL_INSTANCE_AGENT_TOOL_SCHEMAS[name].input as z.ZodObject,
          outputSchema: THCTL_INSTANCE_AGENT_TOOL_SCHEMAS[name].output as z.ZodObject,
        }, async (args, extra) => {
          const threadId = typeof extra._meta?.threadId === "string" ? extra._meta.threadId : undefined;
          if (!threadId) throw Object.assign(new Error("Codex did not provide a thread identity for the instance thctl tool call."), { code: "AI_SESSION_IDENTITY_REQUIRED", statusCode: 400 });
          const session = this.options.resolveSession("codex", threadId);
          if (!session) throw Object.assign(new Error("AI Session was not found for the instance thctl tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
          const result = THCTL_INSTANCE_AGENT_TOOL_SCHEMAS.thctl_instance_connection.output.parse(
            await this.thctlInstanceTools().connection(
              session.id,
              THCTL_INSTANCE_AGENT_TOOL_SCHEMAS.thctl_instance_connection.input.parse(args ?? {}),
              extra.signal,
            ),
          );
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
        });
      }
    }
    const notification = server.registerTool("send_notification", {
      description: NOTIFICATION_AGENT_TOOL_DESCRIPTIONS.send_notification,
      inputSchema: SendNotificationInputSchema,
      outputSchema: SendNotificationResultSchema,
    }, async (args, extra) => {
      const threadId = extra._meta?.threadId;
      if (typeof threadId !== "string" || !threadId) throw Object.assign(new Error("Codex did not provide a thread identity for the notification tool call."), { code: "AI_SESSION_IDENTITY_REQUIRED", statusCode: 400 });
      const session = this.options.resolveSession("codex", threadId);
      if (!session) throw Object.assign(new Error("AI Session was not found for the Story tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      const callId = [extra._meta?.toolCallId, extra._meta?.callId].find((value): value is string => typeof value === "string");
      const result = await this.notify(session, "codex", threadId, callId, args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    });
    if (!enabledTools.includes("send_notification")) notification.disable();
    server.registerTool("agent_run", {
      description: AGENT_INVOCATION_TOOL_DESCRIPTION,
      inputSchema: AGENT_INVOCATION_TOOL_SCHEMA.input,
      outputSchema: AGENT_INVOCATION_TOOL_SCHEMA.output,
    }, async (args, extra) => {
      const threadId = typeof extra._meta?.threadId === "string" ? extra._meta.threadId : undefined;
      if (!threadId) throw Object.assign(new Error("Codex did not provide a thread identity for the Agent tool call."), { code: "AI_SESSION_IDENTITY_REQUIRED", statusCode: 400 });
      const session = this.options.resolveSession("codex", threadId);
      if (!session) throw Object.assign(new Error("AI Session was not found for the Agent tool call."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      const callId = [extra._meta?.toolCallId, extra._meta?.callId].find((value): value is string => typeof value === "string" && value.length > 0);
      const result = AGENT_INVOCATION_TOOL_SCHEMA.output.parse(await this.options.service.invokeAgentRun(
        session,
        args,
        invocationRequestId("codex", threadId, callId),
      ));
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    });
    return server;
  }

  private async notify(session: AiSessionStatus, provider: "opencode" | "codex", providerSessionId: string, callId: string | undefined, args: unknown) {
    if (!callId?.trim()) throw Object.assign(new Error("Notification requires a provider-owned call identity."), {
      code: "NOTIFICATION_IDENTITY_REQUIRED", statusCode: 400,
    });
    const parsed = SendNotificationInputSchema.safeParse(args);
    if (!parsed.success) throw Object.assign(new Error("Invalid notification content."), { code: "NOTIFICATION_INPUT_INVALID", statusCode: 400 });
    return this.options.service.sendNotification(session, parsed.data, invocationRequestId(provider, providerSessionId, callId.trim()));
  }

  private async browserCdpAccess(session: AiSessionStatus): Promise<EmbeddedBrowserCdpAccessResult> {
    if (!this.options.issueBrowserCdpAccess) {
      throw Object.assign(new Error("Browser control is not available in this controlled instance."), { code: "BROWSER_CONTROL_UNSUPPORTED", statusCode: 409 });
    }
    return EmbeddedBrowserCdpAccessResultSchema.parse(await this.options.issueBrowserCdpAccess(session));
  }

  private thctlInstanceTools() {
    if (!this.options.thctlInstanceTools) {
      throw Object.assign(new Error("Instance thctl tools are not available in this controlled instance."), {
        code: "THCTL_INSTANCE_TOOLS_UNAVAILABLE",
        statusCode: 409,
      });
    }
    return this.options.thctlInstanceTools;
  }

  private sessionTriggerTools() {
    if (!this.options.sessionTriggerTools) {
      throw Object.assign(new Error("Session trigger tools are not available in this controlled instance."), {
        code: "SESSION_TRIGGER_TOOLS_UNAVAILABLE",
        statusCode: 409,
      });
    }
    return this.options.sessionTriggerTools;
  }
}
