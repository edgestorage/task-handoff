import { createControlPlaneAiSessionsApi } from "./ai-sessions.ts";
import { createControlPlaneAppSessionsApi } from "./app-sessions.ts";
import { createControlPlaneAppProfilesApi } from "./app-profiles.ts";
import { createControlPlaneAppManagementApi } from "./app-management.ts";
import { createControlPlaneAuthApi } from "./auth.ts";
import { responseSchema } from "@task-handoff/protocol/response-validation";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { createControlPlaneResourcesApi } from "./resources.ts";
import { createControlPlaneTriggersApi } from "./triggers.ts";
import { createControlPlaneUsersApi } from "./users.ts";
import { createControlPlaneBrowserApi } from "./browser.ts";
import { createControlPlaneRemoteDesktopApi } from "./remote-desktop.ts";
import { createControlPlaneStoriesApi } from "./stories.ts";
import { createControlPlaneThMiniAppsApi } from "./th-mini-apps.ts";
import { createControlPlaneAgentsApi } from "./agents.ts";
import { createControlPlaneRepositoryApi } from "./repository.ts";
import { createControlPlaneCatalogApi } from "./catalog.ts";
import { createControlPlaneNodeAdminApi } from "./node-admin.ts";
import { createControlPlaneGitCredentialsApi } from "./git-credentials.ts";
import { createControlPlaneEnvironmentTemplatesApi } from "./environment-templates.ts";
import { createControlPlaneChatGatewayApi } from "./chat-gateway.ts";
import { createControlPlaneAdminApi } from "./control-plane-admin.ts";
import { createOperationApprovalsApi } from "./operation-approvals.ts";
import { createControlPlaneDeviceTrustApi } from "./device-trust.ts";
import { createControlPlaneThctlInstanceConnectionsApi } from "./thctl-instance-connections.ts";
import { createControlPlaneUpdateCenterApi } from "./update-center.ts";
import { createControlPlaneAgentSubscriptionsApi } from "./agent-subscriptions.ts";

export function createControlPlaneClient(transport: ControlPlaneClientTransport) {
  const compatibleTransport: ControlPlaneClientTransport = {
    ...(transport.supportsBrowserChannel ? { supportsBrowserChannel: () => transport.supportsBrowserChannel!() } : {}),
    ...(transport.openBrowserChannel ? { openBrowserChannel: (instanceId, handlers, signal) => transport.openBrowserChannel!(instanceId, handlers, signal) } : {}),
    request(path, schema, init, onUploadProgress) {
      return transport.request(path, responseSchema(schema), init, onUploadProgress);
    },
    ...(transport.requestBinary
      ? { requestBinary: (path: string, init?: RequestInit) => transport.requestBinary!(path, init) }
      : {}),
  };
  return {
    approvals: createOperationApprovalsApi(compatibleTransport),
    deviceTrust: createControlPlaneDeviceTrustApi(compatibleTransport),
    auth: createControlPlaneAuthApi(compatibleTransport),
    users: createControlPlaneUsersApi(compatibleTransport),
    aiSessions: createControlPlaneAiSessionsApi(compatibleTransport),
    agentSubscriptions: createControlPlaneAgentSubscriptionsApi(compatibleTransport),
    appSessions: createControlPlaneAppSessionsApi(compatibleTransport),
    appProfiles: createControlPlaneAppProfilesApi(compatibleTransport),
    apps: createControlPlaneAppManagementApi(compatibleTransport),
    browser: createControlPlaneBrowserApi(compatibleTransport),
    remoteDesktop: createControlPlaneRemoteDesktopApi(compatibleTransport),
    resources: createControlPlaneResourcesApi(compatibleTransport),
    triggers: createControlPlaneTriggersApi(compatibleTransport),
    stories: createControlPlaneStoriesApi(compatibleTransport),
    thMiniApps: createControlPlaneThMiniAppsApi(compatibleTransport),
    agents: createControlPlaneAgentsApi(compatibleTransport),
    repository: createControlPlaneRepositoryApi(compatibleTransport),
    catalog: createControlPlaneCatalogApi(compatibleTransport),
    nodeAdmin: createControlPlaneNodeAdminApi(compatibleTransport),
    updateCenter: createControlPlaneUpdateCenterApi(compatibleTransport),
    gitCredentials: createControlPlaneGitCredentialsApi(compatibleTransport),
    environmentTemplates: createControlPlaneEnvironmentTemplatesApi(compatibleTransport),
    chatGateway: createControlPlaneChatGatewayApi(compatibleTransport),
    admin: createControlPlaneAdminApi(compatibleTransport),
    thctlConnections: createControlPlaneThctlInstanceConnectionsApi(compatibleTransport),
  };
}

export type ControlPlaneClient = ReturnType<typeof createControlPlaneClient>;
