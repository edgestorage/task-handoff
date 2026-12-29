import type { Node } from "../../../api/types";
import { nodeEndpointDisplay } from "./nodeEndpointDisplay.ts";

export function filterNodeDirectory<Target extends Pick<Node, "id" | "name" | "endpoint">>(nodes: Target[], search: string) {
  const query = search.trim().toLowerCase();
  if (!query) return nodes;
  return nodes.filter((node) => [node.name, node.id, nodeEndpointDisplay(node.endpoint)]
    .some((value) => value.toLowerCase().includes(query)));
}
