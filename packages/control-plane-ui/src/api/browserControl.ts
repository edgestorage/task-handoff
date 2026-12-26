import {
  EmbeddedBrowserCreationContextSnapshotSchema,
  EmbeddedBrowserDefaultContextClaimResultSchema,
  type EmbeddedBrowserAccessView,
  type EmbeddedBrowserCreationContextSnapshot,
  type EmbeddedBrowserDefaultContextClaimResult,
} from "@task-handoff/protocol/embedded-browser-control";
import { deleteApiData, getApiData, putApiData } from "./client";
import { sharedControlPlaneClient } from "./sharedClient";

const instanceRoute = (instanceId: string, suffix: string) =>
  `controlled-instances/${encodeURIComponent(instanceId)}/browser-control${suffix}`;

export async function getBrowserCreationContext(
  instanceId: string,
  sourceRef?: string,
  options: { signal?: AbortSignal } = {},
): Promise<EmbeddedBrowserCreationContextSnapshot> {
  const query = new URLSearchParams();
  if (sourceRef?.trim()) query.set("sourceRef", sourceRef.trim());
  const suffix = `/creation-context${query.size ? `?${query.toString()}` : ""}`;
  const data = await getApiData<unknown>(instanceRoute(instanceId, suffix), options);
  return EmbeddedBrowserCreationContextSnapshotSchema.parse(data);
}

export async function claimBrowserCreationContext(
  instanceId: string,
  sourceRef: string,
  expectedRevision: number,
): Promise<EmbeddedBrowserDefaultContextClaimResult> {
  const data = await putApiData<unknown>(instanceRoute(instanceId, "/creation-context"), { sourceRef, expectedRevision });
  return EmbeddedBrowserDefaultContextClaimResultSchema.parse(data);
}

export async function revokeBrowserCreationContext(
  instanceId: string,
  sourceRef: string,
  expectedRevision: number,
): Promise<unknown> {
  return deleteApiData<unknown>(instanceRoute(instanceId, "/creation-context"), { sourceRef, expectedRevision });
}

export const grantBrowserControlAccess = sharedControlPlaneClient.browser.grantControlAccess;
export const denyBrowserControlAccessRequest = sharedControlPlaneClient.browser.denyControlAccess;

export async function getBrowserControlAccess(
  instanceId: string,
  options: { signal?: AbortSignal } = {},
): Promise<EmbeddedBrowserAccessView> {
  return sharedControlPlaneClient.browser.controlAccess(instanceId, options.signal);
}

export async function revokeBrowserControlAccess(instanceId: string): Promise<{ revokedLeases: number }> {
  return deleteApiData<{ revokedLeases: number }>(instanceRoute(instanceId, "/access"));
}
