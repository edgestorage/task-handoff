export const controlPlaneQueryKeys = {
  status: ["control-plane-status"] as const,
  settings: ["control-plane-settings"] as const,
  desktopTurn: ["control-plane-desktop-turn"] as const,
  desktopConnectionOptions: (instanceId?: string) => instanceId ? ["desktop-connection-options", instanceId] as const : ["desktop-connection-options"] as const,
  mobileSessions: ["control-plane-mobile-sessions"] as const,
  cliSessions: ["control-plane-cli-sessions"] as const,
  currentAccess: ["control-plane-current-access"] as const,
  users: ["control-plane-users"] as const,
  roles: ["control-plane-roles"] as const,
  permissions: ["control-plane-permissions"] as const,
  identityProviders: ["control-plane-identity-providers"] as const,
  externalIdentityApprovals: ["control-plane-external-identity-approvals"] as const,
  cloudConnectivity: ["cloud-connectivity"] as const,
  cloudAccessSettings: ["cloud-access-settings"] as const,
  cloudAccount: ["cloud-account"] as const,
  cloudAccountNodes: ["cloud-account-nodes"] as const,
  cloudNodeBinding: ["cloud-node-binding"] as const,
  cloudNodeRelay: ["cloud-node-relay"] as const,
  projects: ["control-plane-projects"] as const,
  models: ["control-plane-models"] as const,
  gitCredentials: ["control-plane-git-credentials"] as const,
  instanceGitCredentialAssignments: (instanceId: string) => ["control-plane-instance-git-credential-assignments", instanceId] as const,
  images: ["control-plane-images"] as const,
  imageOptions: ["control-plane-image-options"] as const,
  marketCatalog: ["control-plane-market-catalog"] as const,
  nodes: ["control-plane-nodes"] as const,
  nodeJoinInviteStatus: (id?: string) => id ? ["nodeJoinInviteStatus", id] as const : ["nodeJoinInviteStatus"] as const,
  stories: (nodeId?: string) => nodeId
    ? ["control-plane-stories", nodeId] as const
    : ["control-plane-stories"] as const,
  localAssistantStory: ["control-plane-stories", "local-assistant"] as const,
  agents: (nodeId?: string) => nodeId
    ? ["control-plane-agents", nodeId] as const
    : ["control-plane-agents"] as const,
  agentOrchestrations: (nodeId?: string) => nodeId
    ? ["control-plane-agents", "orchestrations", nodeId] as const
    : ["control-plane-agents", "orchestrations"] as const,
  storyAgentEntries: (nodeId: string, storyId: string) => ["control-plane-agents", "story-entries", nodeId, storyId] as const,
  storyDecisions: (nodeId: string, storyId: string) => ["control-plane-stories", "decisions", nodeId, storyId] as const,
  storyContextSettings: (nodeId: string, storyId: string) => ["control-plane-stories", "context-settings", nodeId, storyId] as const,
  agentRuns: ["control-plane-agent-runs"] as const,
  controlPlaneProxyInvites: ["control-plane-proxy-invites"] as const,
  controlPlaneProxyBindings: ["control-plane-proxy-bindings"] as const,
  controlPlaneProxyDiagnostics: ["control-plane-proxy-diagnostics"] as const,
  controlPlaneProxyPendingClaims: ["control-plane-proxy-pending-claims"] as const,
  nodeRuntimes: ["control-plane-node-runtimes-payload"] as const,
  nodeLocalFolders: (nodeId?: string) => nodeId
    ? ["control-plane-node-local-folders", nodeId] as const
    : ["control-plane-node-local-folders"] as const,
  nodeControlPlaneTrust: (nodeId?: string) => nodeId
    ? ["control-plane-node-control-plane-trust", nodeId] as const
    : ["control-plane-node-control-plane-trust"] as const,
  nodeImageCatalog: (nodeId?: string) => nodeId
    ? ["node-image-catalog", nodeId] as const
    : ["node-image-catalog"] as const,
  environmentTemplates: (nodeId?: string) => nodeId
    ? ["node-environment-templates", nodeId] as const
    : ["node-environment-templates"] as const,
  instanceBoard: ["instance-board-payload"] as const,
  scopedInstanceBoard: (instanceId?: string) => instanceId
    ? ["instance-board-payload", instanceId] as const
    : ["instance-board-payload"] as const,
  instanceDirectory: ["instance-directory"] as const,
  aiSessions: (instanceId?: string) => ["control-plane-ai-sessions", instanceId || "*"] as const,
  aiSessionWorkspace: (instanceId: string, cwdFolderId?: string) => [
    "control-plane-ai-session-workspace",
    instanceId,
    cwdFolderId || null,
  ] as const,
  appSessions: (instanceId?: string) => ["control-plane-app-sessions", instanceId || "*"] as const,
  thMiniApps: (instanceId?: string) => instanceId
    ? ["control-plane-th-mini-apps", instanceId] as const
    : ["control-plane-th-mini-apps"] as const,
  instanceAppProfiles: (instanceId: string, appId: string) => ["control-plane-instance-app-profiles", instanceId, appId] as const,
  chatBridges: ["chat-gateway-bridges"] as const,
  chatStatus: ["chat-gateway-status"] as const,
};
