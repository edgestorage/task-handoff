import { WORKSPACE_GIT_ENV, LEGACY_WORKSPACE_GIT_ENV } from "@task-handoff/protocol/workspace-git";

export type WorkspaceGitSource = {
  url: string;
  ref: { type: "branch" | "tag"; name: string } | { type: "commit"; commit: string };
  clone?: { depth?: number; submodules?: boolean; lfs?: boolean };
};

/**
 * Workspace Git environment entries for one Git source. Unused keys are written
 * as empty strings so the container environment is fully declared by the node
 * agent and image build metadata cannot leak in as checkout input.
 */
export function workspaceGitEnvironmentEntries(source: WorkspaceGitSource, options: { legacy: boolean }): Array<[string, string]> {
  const refName = source.ref.type === "commit" ? "" : source.ref.name;
  const commit = source.ref.type === "commit" ? source.ref.commit : "";
  const depth = source.clone?.depth ? String(source.clone.depth) : "";
  const submodules = source.clone?.submodules ? "true" : "false";
  const lfs = source.clone?.lfs ? "true" : "false";
  const entries: Array<[string, string]> = [
    [WORKSPACE_GIT_ENV.url, source.url],
    [WORKSPACE_GIT_ENV.ref, refName],
    [WORKSPACE_GIT_ENV.commit, commit],
    [WORKSPACE_GIT_ENV.depth, depth],
    [WORKSPACE_GIT_ENV.submodules, submodules],
    [WORKSPACE_GIT_ENV.lfs, lfs],
  ];
  if (!options.legacy) return entries;
  // Compatibility for v0.0.34: the controlled-instance artifact is hot-swapped
  // independently of the node agent, and the N-1 artifact reads the legacy keys
  // for workspace status. Scripts shipped with this node agent read only the
  // workspace keys. The legacy commit key stays unwritten because images bake it
  // as their build commit.
  return entries.concat([
    [LEGACY_WORKSPACE_GIT_ENV.url, source.url],
    [LEGACY_WORKSPACE_GIT_ENV.ref, refName],
    [LEGACY_WORKSPACE_GIT_ENV.depth, depth],
    [LEGACY_WORKSPACE_GIT_ENV.submodules, submodules],
    [LEGACY_WORKSPACE_GIT_ENV.lfs, lfs],
  ]);
}
