import type { RepositorySessionKind } from "@task-handoff/protocol/repository";
import type { InjectionKey } from "vue";
import { runtimeFileContentUrl, type RepositorySessionTarget } from "../../api/repository.ts";
import { runtimeFileLocation } from "../../apps/control-plane/instance-detail/runtimeFilePath.ts";
import { classifyMarkdownLink } from "./markdown-link-target.ts";

export type RuntimeMarkdownImageResolverOptions = {
  instanceId?: string;
  runtimeCwd?: string;
  runtimeFilesSupported?: boolean;
  sessionId?: string;
  sessionKind?: RepositorySessionKind;
};

export const aiSessionMarkdownImageSrcKey: InjectionKey<(href: string) => string | undefined> = Symbol("ai-session-markdown-image-src");

/**
 * Resolve Markdown image sources through the session runtime-files endpoint.
 * Browsers cannot read absolute host paths, and treating one as a web path
 * silently fetches the SPA fallback instead of the image.
 */
export function createRuntimeMarkdownImageResolver(options: RuntimeMarkdownImageResolverOptions) {
  const instanceId = options.instanceId?.trim();
  const sessionId = options.sessionId?.trim();
  if (!options.runtimeFilesSupported || !instanceId || !sessionId) return undefined;
  const target: RepositorySessionTarget = {
    instanceId,
    sessionId,
    sessionKind: options.sessionKind ?? "ai-session",
  };
  return (href: string) => {
    const raw = href.trim();
    if (!raw || raw.startsWith("#")) return undefined;
    const classified = classifyMarkdownLink(raw);
    if (classified.kind === "web") return classified.url;
    if (classified.kind === "file") {
      const absolute = raw.startsWith("/") || /^[a-z]:[\\/]/i.test(raw) || /^file:\/\//i.test(raw);
      const path = absolute
        ? runtimeFileLocation(raw, options.runtimeCwd || "")?.path ?? classified.path
        : classified.path;
      return runtimeFileContentUrl(target, decodePath(path));
    }
    if (!/^file:\/\//i.test(raw)) return undefined;
    const location = runtimeFileLocation(raw, options.runtimeCwd || "");
    return location ? runtimeFileContentUrl(target, location.path) : undefined;
  };
}

function decodePath(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
