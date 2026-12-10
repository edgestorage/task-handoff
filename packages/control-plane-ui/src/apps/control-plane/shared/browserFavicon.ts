const MAX_FAVICON_URL_LENGTH = 262_144;

export function normalizeBrowserFaviconUrl(value: unknown) {
  if (typeof value !== "string") return undefined;
  const candidate = value.trim();
  if (!candidate || candidate.length > MAX_FAVICON_URL_LENGTH) return undefined;
  if (/^data:image\/[^,;]+(?:;[^,]*)?,/i.test(candidate)) return candidate;
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function firstBrowserFaviconUrl(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  for (const candidate of value) {
    const faviconUrl = normalizeBrowserFaviconUrl(candidate);
    if (faviconUrl) return faviconUrl;
  }
  return undefined;
}
