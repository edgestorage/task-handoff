import { z } from "zod";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { NOTIFICATION_AGENT_TOOL_DESCRIPTIONS, SendNotificationInputSchema } from "@task-handoff/protocol/notification-agent-tools";
import {
  STORY_AGENT_TOOL_DESCRIPTIONS,
  STORY_AGENT_TOOL_NAMES,
  STORY_AGENT_TOOL_SCHEMAS,
  type StoryAgentToolName,
} from "@task-handoff/protocol/story-agent-tools";
import {
  TH_MINI_APP_AGENT_TOOL_DESCRIPTIONS,
  TH_MINI_APP_AGENT_TOOL_NAMES,
  TH_MINI_APP_AGENT_TOOL_SCHEMAS,
  type ThMiniAppAgentToolName,
} from "@task-handoff/protocol/th-mini-app-agent-tools";
import {
  AGENT_INVOCATION_TOOL_DESCRIPTION,
  AGENT_INVOCATION_TOOL_SCHEMA,
} from "@task-handoff/protocol/agent-invocation-tools";
import { BROWSER_AGENT_TOOL_DESCRIPTIONS, BROWSER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/browser-agent-tools";
import {
  THCTL_INSTANCE_AGENT_TOOL_DESCRIPTIONS,
  THCTL_INSTANCE_AGENT_TOOL_SCHEMAS,
} from "@task-handoff/protocol/thctl-instance-agent-tools";
import {
  SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS,
  SESSION_TRIGGER_AGENT_TOOL_NAMES,
  SESSION_TRIGGER_AGENT_TOOL_SCHEMAS,
  type SessionTriggerAgentToolName,
} from "@task-handoff/protocol/session-trigger-agent-tools";

type OpenCodeToolContext = {
  sessionID: string;
  callID?: string;
  abort: AbortSignal;
};

type PluginOptions = {
  endpoint?: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
};

async function invoke(options: PluginOptions, tool: AiSessionAgentToolName, args: unknown, context: OpenCodeToolContext) {
  const endpoint = options.endpoint?.trim();
  const token = options.token?.trim();
  if (!endpoint || !token) throw new Error("TaskHandoff Story tools are not configured.");
  const response = await (options.fetch || globalThis.fetch)(`${endpoint}/invoke`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      provider: "opencode",
      providerSessionId: context.sessionID,
      tool,
      arguments: args,
      ...(context.callID ? { callId: context.callID } : {}),
    }),
    signal: context.abort,
  });
  const payload = await response.json() as { data?: unknown; error?: { code?: string; message?: string } };
  if (!response.ok) {
    const message = payload.error?.message || `TaskHandoff Story tool failed with HTTP ${response.status}.`;
    throw Object.assign(new Error(message), { code: payload.error?.code });
  }
  return JSON.stringify(payload.data);
}

export function createOpenCodeStoryPlugin(options: PluginOptions = {
  endpoint: process.env.TASK_HANDOFF_AGENT_TOOLS_ENDPOINT,
  token: process.env.TASK_HANDOFF_AGENT_TOOLS_TOKEN,
}) {
  const instanceConnectionsEnabled = process.env.TASK_HANDOFF_THCTL_INSTANCE_CONNECTIONS_ENABLED === "1";
  return async () => ({
    tool: Object.fromEntries([
      ...STORY_AGENT_TOOL_NAMES.map((name) => [name, {
      description: STORY_AGENT_TOOL_DESCRIPTIONS[name],
      args: inputShape(name),
      execute: (args: unknown, context: OpenCodeToolContext) => invoke(options, name, args, context),
      }] as const),
      ...TH_MINI_APP_AGENT_TOOL_NAMES.map((name) => [name, {
        description: TH_MINI_APP_AGENT_TOOL_DESCRIPTIONS[name],
        args: inputShape(name),
        execute: (args: unknown, context: OpenCodeToolContext) => invoke(options, name, args, context),
      }] as const),
      ["send_notification", {
        description: NOTIFICATION_AGENT_TOOL_DESCRIPTIONS.send_notification,
        args: SendNotificationInputSchema.shape,
        execute: (args: unknown, context: OpenCodeToolContext) => invoke(options, "send_notification", args, context),
      }],
      ["agent_run", {
        description: AGENT_INVOCATION_TOOL_DESCRIPTION,
        args: AGENT_INVOCATION_TOOL_SCHEMA.input.shape,
        execute: (args: unknown, context: OpenCodeToolContext) => invoke(options, "agent_run", args, context),
      }],
      ...BROWSER_AGENT_TOOL_NAMES.map((name) => [name, {
        description: BROWSER_AGENT_TOOL_DESCRIPTIONS[name],
        args: {},
        execute: (args: unknown, context: OpenCodeToolContext) => invoke(options, name, args, context),
      }] as const),
      ...SESSION_TRIGGER_AGENT_TOOL_NAMES.map((name) => [name, {
        description: SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS[name],
        args: inputShape(name),
        execute: (args: unknown, context: OpenCodeToolContext) => invoke(options, name, args, context),
      }] as const),
      ...(instanceConnectionsEnabled ? [
        ["thctl_instance_connection", {
          description: THCTL_INSTANCE_AGENT_TOOL_DESCRIPTIONS.thctl_instance_connection,
          args: THCTL_INSTANCE_AGENT_TOOL_SCHEMAS.thctl_instance_connection.input.shape,
          execute: (args: unknown, context: OpenCodeToolContext) => invoke(options, "thctl_instance_connection", args, context),
        }],
      ] as const : []),
    ]),
  });
}

function inputShape(name: StoryAgentToolName | ThMiniAppAgentToolName | SessionTriggerAgentToolName) {
  const schema = name.startsWith("th_mini_app_")
    ? TH_MINI_APP_AGENT_TOOL_SCHEMAS[name as ThMiniAppAgentToolName].input
    : name === "list_session_triggers" || name === "set_session_trigger" || name === "remove_session_trigger"
      ? SESSION_TRIGGER_AGENT_TOOL_SCHEMAS[name].input
      : STORY_AGENT_TOOL_SCHEMAS[name as StoryAgentToolName].input;
  if (!(schema instanceof z.ZodObject)) throw new Error(`Story tool ${name} input must be an object schema.`);
  return schema.shape;
}

export default createOpenCodeStoryPlugin();
