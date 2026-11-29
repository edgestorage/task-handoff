import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AssistantStorySnapshotSchema,
  sanitizeAssistantStorySnapshot,
} from "@task-handoff/protocol/assistant-stories";
import {
  LocalAssistantStoryEntrySchema,
  LocalAssistantStoryVisibilityInputSchema,
  LocalAssistantStoryWorkspaceUpdateInputSchema,
} from "@task-handoff/protocol/local-assistant-story";
import {
  nodeAgentCapabilitiesFromPublicNode,
  supportsNodeAssistantStories,
} from "@task-handoff/protocol/node-agent-capabilities";
import type { Node } from "@task-handoff/protocol/control-plane";
import type { ControlPlaneService } from "../application/service.ts";
import { projectNodeAgentStory } from "./node-agent-story.ts";
import { nodeJson } from "./node-agent-request.ts";

const AssistantWorkspaceBodySchema = z.object({ input: LocalAssistantStoryWorkspaceUpdateInputSchema }).strict();
const AssistantVisibilityBodySchema = z.object({ input: LocalAssistantStoryVisibilityInputSchema }).strict();

function unsupportedLocalAssistant(message: string, statusCode: number, code: string) {
  return Object.assign(new Error(message), { statusCode, code });
}

function localAssistantNode(service: ControlPlaneService) {
  const node = service.localNode();
  if (!node) throw unsupportedLocalAssistant("The local Node Agent is not connected.", 404, "LOCAL_NODE_NOT_FOUND");
  if (!supportsNodeAssistantStories(nodeAgentCapabilitiesFromPublicNode(node.capabilities))) {
    throw unsupportedLocalAssistant("The local Node Agent does not support assistant Stories.", 409, "ASSISTANT_STORY_UNSUPPORTED");
  }
  return node;
}

function projectAssistantSnapshot(node: Node, input: unknown) {
  const snapshot = sanitizeAssistantStorySnapshot(input);
  return AssistantStorySnapshotSchema.parse({
    ...snapshot,
    story: projectNodeAgentStory(node, snapshot.story),
  });
}

export function registerLocalAssistantStoryRoutes(app: FastifyInstance, service: ControlPlaneService) {
  app.get("/api/local-assistant-story", async (request) => {
    const node = service.localNode();
    if (!node) return { data: LocalAssistantStoryEntrySchema.parse({ status: "unavailable", reason: "local-node-missing" }) };
    if (!supportsNodeAssistantStories(nodeAgentCapabilitiesFromPublicNode(node.capabilities))) {
      return { data: LocalAssistantStoryEntrySchema.parse({ status: "unavailable", reason: "unsupported", nodeId: node.id }) };
    }
    if (node.connectionEnabled === false || node.status === "offline") {
      return { data: LocalAssistantStoryEntrySchema.parse({ status: "unavailable", reason: "local-node-offline", nodeId: node.id }) };
    }
    try {
      const snapshot = projectAssistantSnapshot(node, await nodeJson(service, node.id, "/assistant-stories/default"));
      return { data: LocalAssistantStoryEntrySchema.parse({ status: "available", snapshot }) };
    } catch (error) {
      request.log.warn({
        nodeId: node.id,
        error: error instanceof Error ? error.message : String(error),
      }, "local assistant snapshot unavailable");
      return { data: LocalAssistantStoryEntrySchema.parse({ status: "unavailable", reason: "request-failed", nodeId: node.id }) };
    }
  });

  app.put("/api/local-assistant-story/workspace", async (request) => {
    const node = localAssistantNode(service);
    const { input } = AssistantWorkspaceBodySchema.parse(request.body || {});
    const snapshot = projectAssistantSnapshot(node, await nodeJson(service, node.id, "/assistant-stories/default/workspace", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
    return { data: snapshot };
  });

  for (const action of ["hide", "show"] as const) {
    app.post(`/api/local-assistant-story/${action}`, async (request) => {
      const node = localAssistantNode(service);
      const { input } = AssistantVisibilityBodySchema.parse(request.body || {});
      const snapshot = projectAssistantSnapshot(node, await nodeJson(service, node.id, `/assistant-stories/default/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }));
      return { data: snapshot };
    });
  }
}
