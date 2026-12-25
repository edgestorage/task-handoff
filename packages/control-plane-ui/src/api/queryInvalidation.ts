import type { QueryClient } from "@tanstack/vue-query";
import { controlPlaneQueryKeys } from "./queryKeys.ts";

export type ControlPlaneQueryDomain =
  | "desktopTurn"
  | "desktopConnectionOptions"
  | "manual"
  | "projects"
  | "images"
  | "market"
  | "models"
  | "nodeEnrollment"
  | "nodeState"
  | "nodeTopology"
  | "nodeRuntimeState"
  | "nodeTrust"
  | "cloudNodeRelay"
  | "nodeFolders"
  | "stories"
  | "agents"
  | "controlPlaneProxy"
  | "instances"
  | "thMiniApps"
  | "chat";

type QueryInvalidator = Pick<QueryClient, "invalidateQueries">;
type QueryKey = readonly unknown[];

const domainQueryKeys: Record<Exclude<ControlPlaneQueryDomain, "manual">, () => QueryKey[]> = {
  desktopTurn: () => [controlPlaneQueryKeys.desktopTurn],
  desktopConnectionOptions: () => [controlPlaneQueryKeys.desktopConnectionOptions()],
  projects: () => [
    controlPlaneQueryKeys.projects,
    controlPlaneQueryKeys.instanceBoard,
  ],
  images: () => [
    controlPlaneQueryKeys.images,
    controlPlaneQueryKeys.imageOptions,
    controlPlaneQueryKeys.nodeImageCatalog(),
    controlPlaneQueryKeys.instanceBoard,
  ],
  market: () => [
    controlPlaneQueryKeys.marketCatalog,
    controlPlaneQueryKeys.imageOptions,
    controlPlaneQueryKeys.nodeImageCatalog(),
  ],
  models: () => [controlPlaneQueryKeys.models],
  nodeState: () => [controlPlaneQueryKeys.nodes],
  nodeEnrollment: () => [controlPlaneQueryKeys.nodeJoinInviteStatus()],
  nodeTopology: () => [
    controlPlaneQueryKeys.nodes,
    controlPlaneQueryKeys.nodeRuntimes,
    controlPlaneQueryKeys.nodeLocalFolders(),
    controlPlaneQueryKeys.nodeImageCatalog(),
    controlPlaneQueryKeys.instanceBoard,
    controlPlaneQueryKeys.models,
  ],
  nodeRuntimeState: () => [
    controlPlaneQueryKeys.nodeRuntimes,
    controlPlaneQueryKeys.instanceBoard,
  ],
  nodeTrust: () => [controlPlaneQueryKeys.nodeControlPlaneTrust()],
  cloudNodeRelay: () => [
    controlPlaneQueryKeys.cloudNodeBinding,
    controlPlaneQueryKeys.cloudAccountNodes,
    controlPlaneQueryKeys.cloudNodeRelay,
    controlPlaneQueryKeys.nodeControlPlaneTrust(),
  ],
  nodeFolders: () => [controlPlaneQueryKeys.nodeLocalFolders()],
  stories: () => [controlPlaneQueryKeys.stories()],
  agents: () => [controlPlaneQueryKeys.agents(), controlPlaneQueryKeys.agentRuns],
  controlPlaneProxy: () => [
    controlPlaneQueryKeys.controlPlaneProxyInvites,
    controlPlaneQueryKeys.controlPlaneProxyBindings,
    controlPlaneQueryKeys.controlPlaneProxyDiagnostics,
    controlPlaneQueryKeys.controlPlaneProxyPendingClaims,
  ],
  instances: () => [
    controlPlaneQueryKeys.instanceBoard,
    controlPlaneQueryKeys.instanceDirectory,
  ],
  thMiniApps: () => [controlPlaneQueryKeys.thMiniApps()],
  chat: () => [
    controlPlaneQueryKeys.chatBridges,
    controlPlaneQueryKeys.chatStatus,
  ],
};

const manualOnlyQueryKeys = () => [
  controlPlaneQueryKeys.status,
  controlPlaneQueryKeys.settings,
] as QueryKey[];

/**
 * Resolves semantic data domains to the query prefixes that project them.
 * Prefix keys intentionally invalidate every parameterized query in a domain.
 */
export function controlPlaneDomainQueryKeys(domains: Iterable<ControlPlaneQueryDomain>): QueryKey[] {
  const keys = new Map<string, QueryKey>();
  const add = (queryKey: QueryKey) => keys.set(JSON.stringify(queryKey), queryKey);

  for (const domain of domains) {
    if (domain === "manual") {
      for (const queryKey of manualOnlyQueryKeys()) add(queryKey);
      for (const resolve of Object.values(domainQueryKeys)) {
        for (const queryKey of resolve()) add(queryKey);
      }
      continue;
    }
    for (const queryKey of domainQueryKeys[domain]()) add(queryKey);
  }

  return [...keys.values()];
}

export async function invalidateControlPlaneDomains(
  queryClient: QueryInvalidator,
  domains: Iterable<ControlPlaneQueryDomain>,
) {
  await Promise.all(controlPlaneDomainQueryKeys(domains).map((queryKey) => (
    queryClient.invalidateQueries({ queryKey })
  )));
}
