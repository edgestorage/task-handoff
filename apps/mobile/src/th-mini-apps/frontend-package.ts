import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import type { ControlPlaneThMiniAppsApi } from '@task-handoff/control-plane-client';
import {
  assertSafeThMiniAppRelativePath,
  ThMiniAppFrontendDeliverySchema,
  type ThMiniAppArtifactFile,
  type ThMiniAppFrontendDelivery,
  type ThMiniAppFrontendArtifactRef,
} from '@task-handoff/protocol/th-mini-apps';

const CACHE_ROOT = 'task-handoff-th-mini-apps';
const VERIFIED_FILE = '.task-handoff-verified.json';

export type MaterializedThMiniAppFrontend = {
  baseUrl: string;
  directory: Directory;
  entryPath: string;
};

export function assertThMiniAppDeliveryMatchesRef(delivery: ThMiniAppFrontendDelivery, ref: ThMiniAppFrontendArtifactRef) {
  if (delivery.ref.digest !== ref.digest
    || delivery.ref.sizeBytes !== ref.sizeBytes
    || delivery.ref.fileCount !== ref.fileCount) {
    throw new Error('The frontend package does not match the active App revision.');
  }
  assertSafeThMiniAppRelativePath(delivery.entry, 'frontend entry');
  if (!delivery.files.some((file) => file.path === delivery.entry)) {
    throw new Error('The frontend package entry file is missing.');
  }
  const paths = new Set<string>();
  let totalSize = 0;
  for (const file of delivery.files) {
    assertSafeThMiniAppRelativePath(file.path);
    if (paths.has(file.path)) throw new Error('The frontend package contains a duplicate file path.');
    paths.add(file.path);
    totalSize += file.sizeBytes;
  }
  if (paths.size !== ref.fileCount || totalSize !== ref.sizeBytes) {
    throw new Error('The frontend package index is incomplete.');
  }
}

export async function thMiniAppFileMatches(file: ThMiniAppArtifactFile, bytes: Uint8Array) {
  if (bytes.byteLength !== file.sizeBytes) return false;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, copy));
  return `sha256:${[...digest].map((value) => value.toString(16).padStart(2, '0')).join('')}` === file.digest;
}

async function cacheKey(instanceId: string, appId: string, revision: number, digest: string) {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `${instanceId}\u0000${appId}\u0000${revision}\u0000${digest}`,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
}

function entryBaseUrl(directory: Directory, entryPath: string) {
  const parent = entryPath.includes('/') ? entryPath.slice(0, entryPath.lastIndexOf('/') + 1) : '';
  return `${directory.uri.replace(/\/$/, '')}/${parent}`;
}

function cachedMarker(directory: Directory, key: string, entryPath: string) {
  const marker = new File(directory, VERIFIED_FILE);
  if (!marker.exists || !new File(directory, entryPath).exists) return false;
  try {
    const value = JSON.parse(marker.textSync()) as { key?: unknown; delivery?: unknown };
    if (value.key !== key) return false;
    const delivery = ThMiniAppFrontendDeliverySchema.safeParse(value.delivery);
    return delivery.success && delivery.data.entry === entryPath;
  } catch {
    return false;
  }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw Object.assign(new Error('The frontend package download was cancelled.'), { name: 'AbortError' });
}

export async function materializeThMiniAppFrontend(input: {
  api: Pick<ControlPlaneThMiniAppsApi, 'frontend' | 'frontendFile'>;
  appId: string;
  expectedRef: ThMiniAppFrontendArtifactRef;
  instanceId: string;
  revision: number;
  signal?: AbortSignal;
}): Promise<MaterializedThMiniAppFrontend> {
  throwIfAborted(input.signal);
  const key = await cacheKey(input.instanceId, input.appId, input.revision, input.expectedRef.digest);
  const root = new Directory(Paths.cache, CACHE_ROOT);
  const target = new Directory(root, key);
  const delivery = await input.api.frontend(input.instanceId, input.appId, input.signal);
  assertThMiniAppDeliveryMatchesRef(delivery, input.expectedRef);
  if (cachedMarker(target, key, delivery.entry)) {
    return { baseUrl: entryBaseUrl(target, delivery.entry), directory: target, entryPath: delivery.entry };
  }

  root.create({ idempotent: true, intermediates: true });
  if (target.exists) target.delete();
  const temporary = new Directory(root, `.tmp-${Crypto.randomUUID()}`);
  temporary.create({ intermediates: true, idempotent: true });
  try {
    for (const file of delivery.files) {
      throwIfAborted(input.signal);
      const downloaded = await input.api.frontendFile(input.instanceId, input.appId, file.path, {
        revision: input.revision,
        digest: input.expectedRef.digest,
      }, input.signal);
      if (!(await thMiniAppFileMatches(file, downloaded.body))) {
        throw new Error(`The frontend file ${file.path} failed integrity verification.`);
      }
      const destination = new File(temporary, file.path);
      destination.create({ intermediates: true, overwrite: true });
      destination.write(downloaded.body);
    }
    const marker = new File(temporary, VERIFIED_FILE);
    marker.create({ intermediates: true, overwrite: true });
    marker.write(JSON.stringify({ key, delivery }));
    await temporary.move(target, { overwrite: true });
  } catch (error) {
    if (temporary.exists) temporary.delete();
    throw error;
  }
  return { baseUrl: entryBaseUrl(target, delivery.entry), directory: target, entryPath: delivery.entry };
}

export async function readThMiniAppEntry(frontend: MaterializedThMiniAppFrontend) {
  return new File(frontend.directory, frontend.entryPath).text();
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self' file: blob: 'unsafe-inline'",
  "style-src 'self' file: blob: 'unsafe-inline'",
  "img-src 'self' file: data: blob:",
  "font-src 'self' file: data: blob:",
  "media-src 'self' file: data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export function createThMiniAppHostDocument(html: string, bridgeScript?: string) {
  const withoutExternalBase = html
    .replace(/<base\b[^>]*>/giu, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"(?:content-security-policy|refresh)"|'(?:content-security-policy|refresh)'|(?:content-security-policy|refresh))[^>]*>/giu, '');
  const viewport = normalizeViewportMeta(withoutExternalBase);
  const script = bridgeScript ? `<script data-task-handoff-th-mini-app-bridge>${bridgeScript.replace(/<\/script/giu, '<\\/script')}</script>` : '';
  const injection = [
    `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`,
    ...(viewport.hasViewport ? [] : ['<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">']),
    script,
  ].join('');
  if (/<head\b[^>]*>/iu.test(viewport.html)) {
    return viewport.html.replace(/<head\b[^>]*>/iu, (head) => `${head}${injection}`);
  }
  if (/<html\b[^>]*>/iu.test(viewport.html)) {
    return viewport.html.replace(/<html\b[^>]*>/iu, (htmlTag) => `${htmlTag}<head>${injection}</head>`);
  }
  return `<!doctype html><html><head>${injection}</head><body>${viewport.html}</body></html>`;
}

function normalizeViewportMeta(html: string) {
  let hasViewport = false;
  const normalized = html.replace(/<meta\b[^>]*>/giu, (tag) => {
    if (!/\bname\s*=\s*(?:"viewport"|'viewport'|viewport)(?=[\s/>])/iu.test(tag)) return tag;
    hasViewport = true;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu.exec(tag);
    if (!content) {
      return tag.replace(/\s*\/?>$/u, ' content="width=device-width, initial-scale=1, viewport-fit=cover">');
    }
    const tokens = (content[1] ?? content[2] ?? content[3] ?? '')
      .split(',')
      .map((token) => token.trim())
      .filter((token) => token && !/^viewport-fit\s*=/iu.test(token));
    tokens.push('viewport-fit=cover');
    const quote = content[1] !== undefined ? '"' : content[2] !== undefined ? "'" : '"';
    return tag.replace(content[0], `content=${quote}${tokens.join(', ')}${quote}`);
  });
  return { hasViewport, html: normalized };
}

export function thMiniAppNavigationAllowed(url: string, directoryUri: string) {
  if (url === 'about:blank' || url.startsWith('about:blank#')) return true;
  try {
    const candidate = new URL(url);
    const root = new URL(directoryUri.endsWith('/') ? directoryUri : `${directoryUri}/`);
    if (candidate.protocol !== 'file:' || root.protocol !== 'file:' || candidate.host !== root.host) return false;
    const candidatePath = normalizeFileUrlPath(candidate.pathname);
    const rootPath = normalizeFileUrlPath(root.pathname);
    return candidatePath !== null
      && rootPath !== null
      && (candidatePath === rootPath || candidatePath.startsWith(`${rootPath}/`));
  } catch {
    return false;
  }
}

function normalizeFileUrlPath(pathname: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const parts: string[] = [];
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return `/${parts.join('/')}`;
}
