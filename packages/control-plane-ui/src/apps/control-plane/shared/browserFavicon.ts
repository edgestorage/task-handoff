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

export function normalizeHistoryFavicon(value: unknown) {
  return typeof value === "string" && value.length <= 8192 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
    ? value : undefined;
}

export async function snapshotBrowserFavicon(url: string, readImage: () => Promise<string | undefined> | undefined) {
  const source = /^data:image\//i.test(url) ? url : await readImage();
  if (!source || !/^data:image\//i.test(source)) return undefined;
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  const scale = 32 / Math.max(image.naturalWidth, image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  context.drawImage(image, (32 - width) / 2, (32 - height) / 2, width, height);
  return normalizeHistoryFavicon(canvas.toDataURL("image/png"));
}
