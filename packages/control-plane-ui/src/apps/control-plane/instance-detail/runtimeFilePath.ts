export type RuntimeFileLocation = {
  column?: number;
  line?: number;
  path: string;
};

export function isAbsoluteRuntimePath(value: string) {
  return value.startsWith("/") || value.startsWith("\\") || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("//");
}

function normalizedRuntimePath(value: string) {
  return value.replaceAll("\\", "/");
}

export function joinRuntimePath(base: string, value: string) {
  const normalizedValue = normalizedRuntimePath(value.trim());
  if (isAbsoluteRuntimePath(normalizedValue)) return normalizedValue;
  const normalizedBase = normalizedRuntimePath(base.trim()).replace(/\/+$/, "");
  const relative = normalizedValue.replace(/^\/+/, "");
  if (!normalizedBase) return `/${relative}`;
  return relative ? `${normalizedBase}/${relative}` : normalizedBase;
}

export function parentRuntimePath(absolutePath: string) {
  const normalized = normalizedRuntimePath(absolutePath).replace(/\/+$/, "");
  if (/^[a-zA-Z]:$/.test(normalized)) return `${normalized}/`;
  if (/^\/\/[^/]+\/[^/]+$/.test(normalized)) return normalized;
  const index = normalized.lastIndexOf("/");
  if (index <= 0) return "/";
  if (index === 2 && /^[a-zA-Z]:\//.test(normalized)) return `${normalized.slice(0, 2)}/`;
  return normalized.slice(0, index);
}

export function runtimePathWithin(root: string, candidate: string) {
  if (normalizedRuntimePath(root) === "/") return candidate.startsWith("/") && !candidate.startsWith("//");
  const normalizedRoot = normalizedRuntimePath(root).replace(/\/+$/, "");
  const normalizedCandidate = normalizedRuntimePath(candidate).replace(/\/+$/, "");
  if (!normalizedRoot) return false;
  const caseInsensitive = /^[a-zA-Z]:\//.test(normalizedRoot) || normalizedRoot.startsWith("//");
  const comparedRoot = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
  const comparedCandidate = caseInsensitive ? normalizedCandidate.toLowerCase() : normalizedCandidate;
  return comparedCandidate === comparedRoot || comparedCandidate.startsWith(`${comparedRoot}/`);
}

export function runtimeFileLocation(href: string, base: string): RuntimeFileLocation | undefined {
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
      if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    } catch {
      return undefined;
    }
  } else {
    path = path.split(/[?#]/, 1)[0] || "";
  }
  try { path = decodeURIComponent(path); } catch {}
  path = normalizedRuntimePath(path);
  if (!path) return undefined;
  return {
    path: joinRuntimePath(base, path),
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  };
}
