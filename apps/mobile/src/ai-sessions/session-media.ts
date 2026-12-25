import { createContext, useEffect, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import type { ControlPlaneClient } from '@task-handoff/control-plane-client';

export const SessionMediaContext = createContext<{ client?: ControlPlaneClient; instanceId: string; sessionId: string } | undefined>(undefined);

type ImageRequest = (signal: AbortSignal) => Promise<{ body: Uint8Array; contentType?: string }>;
type AttachmentKey = { client: ControlPlaneClient; key: string };
type ImageEntry = {
  controller: AbortController;
  ready: Promise<string>;
  file?: File;
  bytes: number;
  references: number;
};
type ImageCache = Map<string, ImageEntry>;

const attachmentImages = new WeakMap<ControlPlaneClient, ImageCache>();
const MAX_IDLE_IMAGES = 48;
const MAX_IDLE_BYTES = 64 * 1024 * 1024;
let cacheDirectory: Directory | undefined;

function attachmentDirectory() {
  if (!cacheDirectory) {
    const directory = new Directory(Paths.cache, 'session-attachment-images');
    if (directory.exists) directory.delete();
    cacheDirectory = directory;
  }
  if (!cacheDirectory.exists) cacheDirectory.create({ idempotent: true, intermediates: true });
  return cacheDirectory;
}

function dispose(entry: ImageEntry) {
  entry.controller.abort();
  try { entry.file?.delete(); } catch { /* The OS can evict cache files independently. */ }
  entry.file = undefined;
}

export function clearAttachmentImages(client: ControlPlaneClient) {
  const cache = attachmentImages.get(client);
  if (!cache) return;
  attachmentImages.delete(client);
  for (const entry of cache.values()) dispose(entry);
  cache.clear();
}

export function forgetAttachmentImage({ client, key }: AttachmentKey) {
  const cache = attachmentImages.get(client);
  const entry = cache?.get(key);
  if (!cache || !entry) return;
  cache.delete(key);
  dispose(entry);
}

function pruneIdleImages(cache: ImageCache) {
  let bytes = 0;
  let count = 0;
  for (const [key, entry] of Array.from(cache).reverse()) {
    if (entry.references) continue;
    if (count >= MAX_IDLE_IMAGES || bytes + entry.bytes > MAX_IDLE_BYTES) {
      cache.delete(key);
      dispose(entry);
      continue;
    }
    count += 1;
    bytes += entry.bytes;
  }
}

function acquireImage(load: ImageRequest, mime: string | undefined, client: ControlPlaneClient | undefined, key: string) {
  const cache = client ? attachmentImages.get(client) ?? new Map<string, ImageEntry>() : undefined;
  if (client && cache) attachmentImages.set(client, cache);
  let entry = cache?.get(key);
  if (entry?.file && !entry.file.exists) {
    cache?.delete(key);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const created: ImageEntry = {
      controller, references: 0, bytes: 0,
      ready: load(controller.signal).then((response) => {
        if (controller.signal.aborted) throw new Error('Image request cancelled');
        const contentType = mime || response.contentType?.split(';')[0]?.trim();
        const extension = contentType?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'image';
        const file = new File(cache ? attachmentDirectory() : Paths.cache, `session-image-${Crypto.randomUUID()}.${extension}`);
        created.file = file;
        file.create();
        file.write(response.body);
        created.bytes = response.body.byteLength;
        return file.uri;
      }).catch((error) => {
        if (cache?.get(key) === created) cache.delete(key);
        dispose(created);
        throw error;
      }),
    };
    entry = created;
    cache?.set(key, entry);
  }
  entry.references += 1;
  return {
    ready: entry.ready,
    release() {
      if (--entry.references) return;
      if (!cache || cache.get(key) !== entry || !entry.file) {
        if (cache?.get(key) === entry) cache.delete(key);
        dispose(entry);
        return;
      }
      cache.delete(key);
      cache.set(key, entry);
      pruneIdleImages(cache);
    },
  };
}

export function useRemoteSessionImage(load: ImageRequest, mime?: string, attachment?: AttachmentKey) {
  const client = attachment?.client;
  const key = attachment?.key ?? '';
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ load: ImageRequest; mime?: string; key: string; attempt: number; uri?: string; failed?: boolean } | undefined>(() => {
    const file = client && attachmentImages.get(client)?.get(key)?.file;
    return file?.exists ? { load, mime, key, attempt, uri: file.uri } : undefined;
  });
  const current = result?.load === load && result.mime === mime && result.key === key && result.attempt === attempt ? result : undefined;
  useEffect(() => {
    let active = true;
    const image = acquireImage(load, mime, client, key);
    void image.ready.then((uri) => {
      if (active) setResult({ load, mime, key, attempt, uri });
    }, () => { if (active) setResult({ load, mime, key, attempt, failed: true }); });
    return () => {
      active = false;
      image.release();
    };
  }, [load, mime, client, key, attempt]);
  return { uri: current?.uri, failed: Boolean(current?.failed), retry: () => {
    if (attachment && current?.uri) forgetAttachmentImage(attachment);
    setAttempt((value) => value + 1);
  } };
}
