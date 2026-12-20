import type { FastifyInstance } from "fastify";
import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneChatGatewayRuntime } from "../chat/gateway/runtime.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import type { OperationApprovals } from "../approvals/operation-approvals.ts";
import type { ControlPlaneAuth } from "../auth/service.ts";
import type { ControlPlaneAiSessionAggregator } from "../sessions/ai-session-aggregator.ts";
import type { ControlPlaneAppSessionAggregator } from "../sessions/app-session-aggregator.ts";
import type { AiSessionAttachmentStore } from "../sessions/ai-session-attachments.ts";
import type { AiSessionAttachmentCache } from "../sessions/ai-session-attachment-cache.ts";
import type {
  ControlPlaneNodeAgentTunnelTransport,
  ControlPlaneNodeEventSubscriber,
} from "../nodes/tunnel.ts";
import { registerCatalogRoutes } from "./catalog-routes.ts";
import { registerChatGatewayRoutes } from "./chat-gateway-routes.ts";
import { registerInstanceRoutes } from "./instance-routes.ts";
import { registerEnvironmentTemplateRoutes } from "./environment-template-routes.ts";
import { registerNodeRoutes } from "./node-routes.ts";
import { registerSessionRoutes } from "./session-routes.ts";
import { registerTriggerRoutes } from "./trigger-routes.ts";
import { registerStoryRoutes } from "./story-routes.ts";
import { registerLocalAssistantStoryRoutes } from "./local-assistant-story-routes.ts";
import { registerThMiniAppRoutes } from "./th-mini-app-routes.ts";
import { registerAgentOrchestrationRoutes, registerAgentRoutes } from "./agent-routes.ts";
import type { ControlPlaneAgentAggregator } from "../agents/agent-aggregator.ts";

type ErrorPayload = (error: unknown) => {
  statusCode: number;
  code: string;
  message: string;
};

export type RegisterControlPlaneManagementRoutesOptions = {
  app: FastifyInstance;
  service: ControlPlaneService;
  events: ControlPlaneEventBus;
  operationApprovals: OperationApprovals;
  auth: ControlPlaneAuth;
  appSessionAggregator: ControlPlaneAppSessionAggregator;
  aiSessionAggregator: ControlPlaneAiSessionAggregator;
  chatGateway: ControlPlaneChatGatewayRuntime;
  aiSessionAttachments: AiSessionAttachmentStore;
  aiSessionAttachmentCache: AiSessionAttachmentCache;
  nodeAgentTunnel: ControlPlaneNodeAgentTunnelTransport;
  nodeEventSubscriber: ControlPlaneNodeEventSubscriber;
  agentAggregator: ControlPlaneAgentAggregator;
  errorPayload: ErrorPayload;
  onInstanceDeleted?: (instanceId: string) => Promise<void>;
  releaseCloudRelayNode?: (nodeHandle: string) => Promise<void>;
};

export function registerControlPlaneManagementRoutes(options: RegisterControlPlaneManagementRoutesOptions) {
  const {
    app,
    service,
    events,
    operationApprovals,
    auth,
    appSessionAggregator,
    aiSessionAggregator,
    chatGateway,
    aiSessionAttachments,
    aiSessionAttachmentCache,
    nodeAgentTunnel,
    nodeEventSubscriber,
    agentAggregator,
    errorPayload,
    onInstanceDeleted,
    releaseCloudRelayNode,
  } = options;

  registerCatalogRoutes({ app, service, events });
  registerNodeRoutes({ app, service, events, nodeAgentTunnel, nodeEventSubscriber, errorPayload, operationApprovals, auth, releaseCloudRelayNode });
  registerInstanceRoutes({ app, service, events, onInstanceDeleted, operationApprovals, auth });
  registerEnvironmentTemplateRoutes(app, service, events);
  registerSessionRoutes({ app, service, events, auth, appSessionAggregator, aiSessionAggregator, aiSessionAttachments, aiSessionAttachmentCache });
  registerTriggerRoutes({ app, service, events, auth });
  registerChatGatewayRoutes({ app, service, chatGateway });
  registerStoryRoutes(app, service);
  registerLocalAssistantStoryRoutes(app, service);
  registerThMiniAppRoutes(app, service);
  registerAgentRoutes(app, service, agentAggregator);
  registerAgentOrchestrationRoutes(app, service, agentAggregator);
}
