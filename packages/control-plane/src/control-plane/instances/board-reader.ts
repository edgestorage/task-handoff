import {
  CONTROL_PLANE_PROTOCOL_VERSION,
  instanceLivenessAt,
  projectInstanceConnectionStatus,
  type ControlledInstance,
  type SelectableImage,
  type InstanceImageSnapshot,
  type Node,
  type NodeRuntime,
  type Project,
} from "@task-handoff/protocol/control-plane";
import { aiSessionsBoardSummary } from "@task-handoff/protocol/ai-sessions";
import { publicInstanceWithAccess, publicNode } from "../public-records.ts";
import type { NodeAgentScopedError } from "../nodes/client.ts";
import type { NodeFleetResourceState } from "../nodes/gateway.ts";

export type InstanceBoardReaderInput = {
  projects: Project[];
  images: SelectableImage[];
  nodes: Node[];
  runtimes: NodeRuntime[];
  instances: ControlledInstance[];
  nodeErrors?: NodeAgentScopedError[];
  nodeStates?: NodeFleetResourceState[];
};

export type InstanceBoardResult = {
  items: ReturnType<typeof boardInstance>[];
  nodeErrors: NodeAgentScopedError[];
  nodeStates: NodeFleetResourceState[];
};

export class InstanceBoardReader {
  read(input: InstanceBoardReaderInput): InstanceBoardResult {
    const projects = new Map(input.projects.map((project) => [project.id, project]));
    const images = new Map(input.images.map((image) => [image.id, image]));
    const nodes = new Map(input.nodes.map((node) => [node.id, node]));
    const runtimes = new Map(input.runtimes.map((runtime) => [`${runtime.nodeId}:${runtime.id}`, runtime]));
    const currentTime = Date.now();
    return {
      items: input.instances.map((instance) => boardInstance({
        instance,
        currentTime,
        project: instance.projectId ? projects.get(instance.projectId) : undefined,
        image: instance.imageSnapshot || (instance.imageSelection ? images.get(instance.imageSelection.imageId) : undefined),
        node: nodes.get(instance.nodeId),
        runtime: runtimes.get(`${instance.nodeId}:${instance.runtimeId}`),
      })),
      nodeErrors: input.nodeErrors || [],
      nodeStates: input.nodeStates || [],
    };
  }
}

function boardInstance(input: {
  instance: ControlledInstance;
  currentTime: number;
  project?: Project;
  image?: SelectableImage | InstanceImageSnapshot;
  node?: Node;
  runtime?: NodeRuntime;
}) {
  const heartbeatAgeMs = input.instance.lastHeartbeatAt ? input.currentTime - Date.parse(input.instance.lastHeartbeatAt) : undefined;
  const nodeDisconnected = input.node?.connectionEnabled === false;
  const connectionStatus = projectInstanceConnectionStatus({
    current: input.instance.connectionStatus,
    nodeConnectionEnabled: input.node?.connectionEnabled,
    liveness: instanceLivenessAt(input.instance.lastHeartbeatAt, input.currentTime),
  });
  const item = publicInstanceWithAccess(input.instance, input.node);
  return {
    ...item,
    aiSessions: aiSessionsBoardSummary(item.aiSessions),
    connectionStatus,
    ready: nodeDisconnected ? false : item.ready,
    access: nodeDisconnected ? { ...item.access, status: "endpoint-unreachable" as const } : item.access,
    heartbeatAgeMs,
    project: input.project,
    image: input.image,
    node: input.node ? publicNode(input.node) : undefined,
    runtime: input.runtime,
    protocolCompatible: !input.instance.protocolVersion || input.instance.protocolVersion === CONTROL_PLANE_PROTOCOL_VERSION,
  };
}
