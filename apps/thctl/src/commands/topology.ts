import { z } from "zod";
import {
  ControlPlaneInstanceDirectoryEntrySchema,
  ControlPlaneNodeDirectoryEntrySchema,
  directoryInstanceShellCapabilities,
  directoryRemoteDesktopCapabilities,
  type ControlPlaneInstanceDirectoryEntry,
} from "@task-handoff/protocol/control-plane-directory";
import { InstanceShellCapabilitiesSchema } from "@task-handoff/protocol/instance-shell";
import { CLI_EXIT_CODES, ThctlError } from "../errors.ts";
import { openConnection, type CliContext, type CliInvocation } from "../runtime.ts";
import { requireArgument } from "./support.ts";

const scope = z.object({ profile: z.string(), controlPlaneId: z.string() });
const nodeSummary = ControlPlaneNodeDirectoryEntrySchema.pick({
  id: true, name: true, status: true, health: true, connectionMode: true, connectionEnabled: true,
});
const nodeDetail = nodeSummary.extend({
  ...ControlPlaneNodeDirectoryEntrySchema.pick({ connectionPhase: true, lastSeenAt: true, observedAt: true }).shape,
  errorCode: z.string().optional(),
});
const instanceSummary = ControlPlaneInstanceDirectoryEntrySchema.pick({
  id: true, name: true, nodeId: true, status: true, health: true, connectionStatus: true, ready: true,
}).extend({ runtime: z.string(), platform: z.string() });
const instanceDetail = instanceSummary.extend({
  ...ControlPlaneInstanceDirectoryEntrySchema.pick({
    observedAt: true, lastHeartbeatAt: true, heartbeatAgeMs: true, workspace: true, availableActions: true,
  }).shape,
  shell: InstanceShellCapabilitiesSchema.optional(),
  errorCode: z.string().optional(),
});
export const overviewSchema = scope.extend({
  nodes: z.array(nodeSummary.extend({ instances: z.array(instanceSummary) })),
  unmatchedInstances: z.array(instanceSummary),
});
export const nodeInspectSchema = scope.extend({ node: nodeDetail, instances: z.array(instanceSummary) });
export const instanceInspectSchema = scope.extend({ node: nodeSummary.nullable(), instance: instanceDetail });

async function directories(context: CliContext) {
  const { client, profile } = await openConnection(context);
  const [nodes, instances] = await Promise.all([
    client.resources.nodes(context.signal), client.resources.instanceBoard(context.signal),
  ]);
  return { scope: { profile: profile.label, controlPlaneId: profile.controlPlaneId }, nodes, instances };
}

function select<Entry extends { id: string; name: string }>(entries: Entry[], target: string, kind: "node" | "instance") {
  const byId = entries.find((entry) => entry.id === target);
  if (byId) return byId;
  const matches = entries.filter((entry) => entry.name === target);
  if (!matches.length) {
    throw new ThctlError(`CLI_${kind.toUpperCase()}_NOT_FOUND`, `No visible ${kind} matches \`${target}\`.`, CLI_EXIT_CODES.notFound);
  }
  if (matches.length > 1) {
    const candidates = matches.map(({ id, name }) => ({ id, name }));
    throw new ThctlError("CLI_AMBIGUOUS_TARGET", `Multiple ${kind}s match \`${target}\`. Use an ID: ${matches.map((entry) => entry.id).join(", ")}.`, CLI_EXIT_CODES.conflict, { candidates });
  }
  return matches[0]!;
}

function summarize(entry: ControlPlaneInstanceDirectoryEntry) {
  return instanceSummary.parse({
    ...entry, runtime: entry.runtime.type ?? "unknown",
    platform: directoryRemoteDesktopCapabilities(entry.capabilities)?.platform ?? "unknown",
  });
}

const columns = ["node", "nodeStatus", "connectionMode", "instance", "status", "connectionStatus", "ready", "runtime", "platform", "nodeId", "instanceId"]
  .map((key) => ({ key, header: key }));

function tableRows(node: z.infer<typeof nodeSummary> | null, instances: z.infer<typeof instanceSummary>[]) {
  const row = { node: node?.name, nodeId: node?.id, nodeStatus: node?.status, connectionMode: node?.connectionMode };
  if (!instances.length) return [row];
  return instances.map((entry) => ({ ...row, ...entry, instance: entry.name, instanceId: entry.id }));
}

export async function overview(context: CliContext) {
  const directory = await directories(context);
  const nodes = directory.nodes.map((entry) => ({ ...nodeSummary.parse(entry), instances: [] as z.infer<typeof instanceSummary>[] }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const unmatchedInstances: z.infer<typeof instanceSummary>[] = [];
  for (const entry of directory.instances) {
    (byId.get(entry.nodeId)?.instances ?? unmatchedInstances).push(summarize(entry));
  }
  if (context.output.json) return { data: { ...directory.scope, nodes, unmatchedInstances } };
  const rows = nodes.flatMap((node) => tableRows(node, node.instances));
  if (unmatchedInstances.length) rows.push(...tableRows(null, unmatchedInstances));
  return { data: rows, columns, message: `${directory.scope.profile} (${directory.scope.controlPlaneId})` };
}

export async function nodeInspect(context: CliContext, invocation: CliInvocation) {
  const directory = await directories(context);
  const match = select(directory.nodes, requireArgument(invocation, "target"), "node");
  const node = nodeDetail.parse({ ...match, errorCode: match.error?.code });
  const instances = directory.instances.filter((entry) => entry.nodeId === node.id).map(summarize);
  if (context.output.json) return { data: { ...directory.scope, node, instances } };
  return { data: tableRows(node, instances), columns, message: `Health: ${node.health}; last seen: ${node.lastSeenAt ?? "unknown"}` };
}

export async function instanceInspect(context: CliContext, invocation: CliInvocation) {
  const directory = await directories(context);
  const entry = select(directory.instances, requireArgument(invocation, "target"), "instance");
  const owner = directory.nodes.find((candidate) => candidate.id === entry.nodeId);
  const node = owner ? nodeSummary.parse(owner) : null;
  const instance = instanceDetail.parse({
    ...entry, ...summarize(entry), shell: directoryInstanceShellCapabilities(entry.capabilities), errorCode: entry.error?.code,
  });
  if (context.output.json) return { data: { ...directory.scope, node, instance } };
  return { data: tableRows(node, [instance]), columns, message: `Health: ${instance.health}; workspace: ${instance.workspace.path ?? instance.workspace.status}` };
}
