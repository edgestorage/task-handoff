import http from 'node:http';
import https from 'node:https';
import { createInterface } from 'node:readline';
import type { KubeConfig, Watch } from '@kubernetes/client-node';

/**
 * SDK 2.0.2 Watch has a private, fixed 30s inactivity timeout. Kubernetes does
 * not guarantee periodic bookmarks, so healthy quiet streams are disconnected
 * and advertised as stale. Keep SDK authentication/TLS/proxy handling, but use
 * Node's streaming HTTP transport with a header deadline and TCP keepalive.
 * Remove this bridge when the SDK exposes a configurable stream timeout.
 */
export class KubernetesStreamWatch implements Pick<Watch, 'watch'> {
  private readonly config: KubeConfig;
  private readonly headerTimeoutMs: number;
  constructor(config: KubeConfig, headerTimeoutMs = 30_000) {
    this.config = config;
    this.headerTimeoutMs = headerTimeoutMs;
  }

  async watch(...[path, query, callback, done]: Parameters<Watch['watch']>): ReturnType<Watch['watch']> {
    const cluster = this.config.getCurrentCluster();
    if (!cluster) throw new Error('Kubernetes watch requires an active cluster.');
    const url = new URL(cluster.server + path);
    url.searchParams.set('watch', 'true');
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const options: https.RequestOptions = { method: 'GET' };
    await this.config.applyToHTTPSOptions(options);
    const controller = new AbortController();
    return new Promise<AbortController>((resolve) => {
      let finished = false;
      let response: http.IncomingMessage | undefined;
      let lines: ReturnType<typeof createInterface> | undefined;
      let request: http.ClientRequest;
      const finish = (error?: unknown) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', abort);
        lines?.close();
        response?.destroy();
        request?.destroy();
        try { done(error ?? null); } finally { resolve(controller); }
      };
      const abort = () => finish(controller.signal.reason);
      const timer = setTimeout(() => finish(Object.assign(new Error('Kubernetes watch response headers timed out.'), {
        code: 'KUBERNETES_WATCH_HEADER_TIMEOUT',
      })), this.headerTimeoutMs);
      timer.unref();
      controller.signal.addEventListener('abort', abort, { once: true });
      try {
        request = (url.protocol === 'https:' ? https : http).request(url, options, (incoming) => {
          if (finished) { incoming.destroy(); return; }
          response = incoming;
          clearTimeout(timer);
          if (incoming.statusCode !== 200) {
            finish(Object.assign(new Error('Kubernetes watch request failed.'), { statusCode: incoming.statusCode }));
            return;
          }
          incoming.on('error', finish);
          incoming.on('close', () => finish());
          lines = createInterface({ input: incoming });
          lines.on('error', finish);
          lines.on('close', () => finish());
          lines.on('line', (line) => {
            if (finished) return;
            try {
              const event = JSON.parse(line);
              callback(event.type, event.object, event);
            } catch {
              finish(new Error('Kubernetes watch received an invalid event.'));
            }
          });
          resolve(controller);
        });
        request.on('socket', (socket) => socket.setKeepAlive(true, 30_000));
        request.on('error', finish);
        request.end();
      } catch { finish(new Error('Kubernetes watch could not start.')); }
    });
  }
}
