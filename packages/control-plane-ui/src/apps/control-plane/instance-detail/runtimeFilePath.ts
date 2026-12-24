import { isRuntimeFileUnsupportedError, normalizeRuntimePath } from "@task-handoff/control-plane-client";

export { isRuntimeFileUnsupportedError, normalizeRuntimePath };

export type RuntimeFileLocation = {
  column?: number;
  line?: number;
  path: string;
};

export function isAbsoluteRuntimePath(value: string) {
  const normalized = normalizeRuntimePath(value);
  return normalized.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(normalized);
}

export function joinRuntimePath(base: string, value: string) {
  const normalizedValue = normalizeRuntimePath(value.trim());
  if (isAbsoluteRuntimePath(normalizedValue)) return normalizedValue;
  const normalizedBase = normalizeRuntimePath(base.trim()).replace(/\/+$/, "");
  const relative = normalizedValue.replace(/^\/+/, "");
  if (!normalizedBase) return `/${relative}`;
  return relative ? `${normalizedBase}/${relative}` : normalizedBase;
}

export function parentRuntimePath(absolutePath: string) {
  const normalized = normalizeRuntimePath(absolutePath).replace(/\/+$/, "");
  if (/^[a-zA-Z]:$/.test(normalized)) return `${normalized}/`;
  if (/^\/\/[^/]+\/[^/]+$/.test(normalized)) return normalized;
  const index = normalized.lastIndexOf("/");
  if (index <= 0) return "/";
  if (index === 2 && /^[a-zA-Z]:\//.test(normalized)) return `${normalized.slice(0, 2)}/`;
  return normalized.slice(0, index);
}

export function runtimePathWithin(root: string, candidate: string) {
  const rootPath = normalizeRuntimePath(root);
  const candidatePath = normalizeRuntimePath(candidate);
  if (rootPath === "/") return candidatePath.startsWith("/") && !candidatePath.startsWith("//");
  const normalizedRoot = rootPath.replace(/\/+$/, "");
  const normalizedCandidate = candidatePath.replace(/\/+$/, "");
  if (!normalizedRoot) return false;
  const caseInsensitive = /^[a-zA-Z]:\//.test(normalizedRoot) || normalizedRoot.startsWith("//");
  const comparedRoot = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
  const comparedCandidate = caseInsensitive ? normalizedCandidate.toLowerCase() : normalizedCandidate;
  return comparedCandidate === comparedRoot || comparedCandidate.startsWith(`${comparedRoot}/`);
}

export function parseRuntimeFileLocation(href: string): RuntimeFileLocation | undefined {
  let path = href.trim();
  if (!path) return undefined;
  const fragment = /#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i.exec(path);
  const suffix = fragment ? undefined : /:(\d+)(?::(\d+))?$/.exec(path);
  const line = fragment ? Number(fragment[1]) : suffix ? Number(suffix[1]) : undefined;
  const column = fragment?.[2] ? Number(fragment[2]) : suffix?.[2] ? Number(suffix[2]) : undefined;
  if (fragment) path = path.slice(0, fragment.index);
  else if (suffix) path = path.slice(0, suffix.index);
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      path = url.hostname ? `//${url.hostname}${url.pathname}` : url.pathname;
    } catch {
      return undefined;
    }
  } else {
    path = path.split(/[?#]/, 1)[0] || "";
  }
  try { path = decodeURIComponent(path); } catch {}
  path = normalizeRuntimePath(path);
  if (!path) return undefined;
  return {
    path,
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  };
}

export function runtimeFileLocation(href: string, base: string): RuntimeFileLocation | undefined {
  const location = parseRuntimeFileLocation(href);
  return location && { ...location, path: joinRuntimePath(base, location.path) };
}
