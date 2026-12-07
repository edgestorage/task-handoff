import { createContext, useEffect, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import type { ControlPlaneClient } from '@task-handoff/control-plane-client';

export const SessionMediaContext = createContext<{ client?: ControlPlaneClient; instanceId: string; sessionId: string } | undefined>(undefined);

type ImageRequest = (signal: AbortSignal) => Promise<{ body: Uint8Array; contentType?: string }>;

export function useRemoteSessionImage(load: ImageRequest, mime?: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ load: ImageRequest; mime?: string; attempt: number; uri?: string; failed?: boolean }>();
  const current = result?.load === load && result.mime === mime && result.attempt === attempt ? result : undefined;
  useEffect(() => {
    const controller = new AbortController();
    let file: File | undefined;
    void load(controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      const contentType = mime || response.contentType?.split(';')[0]?.trim();
      const extension = contentType?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'image';
      file = new File(Paths.cache, `session-image-${Crypto.randomUUID()}.${extension}`);
      file.create();
      file.write(response.body);
      setResult({ load, mime, attempt, uri: file.uri });
    }).catch(() => { if (!controller.signal.aborted) setResult({ load, mime, attempt, failed: true }); });
    return () => {
      controller.abort();
      try { file?.delete(); } catch { /* Cache eviction may have already removed this copy. */ }
    };
  }, [load, mime, attempt]);
  return { uri: current?.uri, failed: Boolean(current?.failed), retry: () => setAttempt((value) => value + 1) };
}
