import { computed, onScopeDispose, ref, shallowRef } from 'vue';
import { StandardReconnectTimer } from '@task-handoff/core/core/reconnect';
import { createNodeInstallWatch, type ControlPlaneNodeAdminApi } from '@task-handoff/control-plane-client';
import type { NodeInstallDecision, NodeInstallSnapshot, NodeInstallTarget } from '@task-handoff/protocol/control-plane';

type InstallApi = Pick<ControlPlaneNodeAdminApi, 'createInstallIntent' | 'installSnapshot' | 'decideInstall'>;

function retryableSnapshotFailure(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  if ('status' in error && typeof error.status === 'number') {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return ('retryable' in error && error.retryable === true) || error instanceof TypeError;
}

export function useNodeInstallClaim(api: InstallApi, approved: (nodeId: string, fingerprint?: string) => void, target: NodeInstallTarget = 'direct') {
  const view = shallowRef<NodeInstallSnapshot>();
  const busy = ref(false);
  const connected = ref(false);
  const failed = shallowRef<unknown>();
  const pending = computed(() => view.value?.status === 'waiting' || view.value?.status === 'pending');
  const retry = new StandardReconnectTimer();
  let socket: WebSocket | undefined;
  let stream: ReturnType<typeof createNodeInstallWatch> | undefined;
  let disposed = false;
  let generation = 0;
  let confirmed: { nodeId: string; fingerprint: string } | undefined;

  function disconnect() {
    generation++;
    retry.cancel();
    connected.value = false;
    stream?.disconnect();
    socket?.close();
    socket = undefined;
  }

  function receive(snapshot: NodeInstallSnapshot) {
    if (disposed) return;
    const previous = view.value;
    view.value = snapshot;
    if (!pending.value) disconnect();
    if (snapshot.status === 'approved' && snapshot.nodeId) {
      const candidates = previous?.revision === snapshot.revision - 1
        ? previous.candidates.filter(item => item.nodeId === snapshot.nodeId && item.online) : [];
      const fingerprint = confirmed?.nodeId === snapshot.nodeId ? confirmed.fingerprint : candidates.length === 1 ? candidates[0].fingerprint : undefined;
      approved(snapshot.nodeId, fingerprint);
    }
  }

  function failure(error: unknown) {
    disconnect();
    if (error && typeof error === 'object' && 'code' in error && error.code === 'NODE_INSTALL_NOT_FOUND') {
      stream = undefined;
      view.value = undefined;
    }
    failed.value = error;
  }

  function snapshotFailure(error: unknown) {
    failure(error);
    if (!disposed && pending.value && retryableSnapshotFailure(error)) retry.schedule(() => { void reconnect(); });
  }

  async function reconnect() {
    if (disposed || !stream || !pending.value) return;
    disconnect();
    failed.value = undefined;
    const attempt = generation;
    await stream.reconnect();
    if (attempt !== generation || !pending.value) return;
    const url = new URL(stream.path, window.location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    try {
      const channel = new WebSocket(url);
      socket = channel;
      channel.onmessage = (event) => {
        if (channel !== socket) return;
        try {
          const change: unknown = JSON.parse(event.data);
          void stream?.changed(change);
          connected.value = true;
          retry.reset();
        } catch (error) { failure(error); }
      };
      channel.onclose = (event) => {
        if (channel !== socket) return;
        disconnect();
        if (event.code === 1008) failure(new Error('NODE_INSTALL_SUBSCRIPTION_DENIED'));
        else retry.schedule(() => { void reconnect(); });
      };
    } catch (error) { failure(error); }
  }

  async function start(origin: string) {
    if (disposed || busy.value || pending.value || view.value?.status === 'approved') return;
    busy.value = true;
    failed.value = undefined;
    try {
      const initial = await api.createInstallIntent(origin, target);
      if (disposed) {
        await api.decideInstall(initial.installId, { action: 'cancel', expectedRevision: initial.revision }, target);
        return;
      }
      retry.reset();
      stream = createNodeInstallWatch({ installId: initial.installId, target, api, snapshot: receive, failed: snapshotFailure });
      stream.accept(initial);
      await reconnect();
    } catch (error) { failure(error); }
    finally { busy.value = false; }
  }

  async function decide(decision: NodeInstallDecision) {
    const current = view.value;
    if (!stream || !current || busy.value || !pending.value || decision.expectedRevision !== current.revision) return;
    if (decision.action !== 'cancel' && !connected.value) return;
    busy.value = true;
    try {
      const result = await api.decideInstall(current.installId, decision, target);
      if (decision.action === 'approve' && result.revision === decision.expectedRevision + 1) confirmed = decision;
      if (!disposed) stream.accept(result);
    } catch (error) {
      if (!disposed) {
        await reconnect();
        if (pending.value && !failed.value) failed.value = error;
      }
    } finally { confirmed = undefined; busy.value = false; }
  }

  onScopeDispose(() => {
    disposed = true;
    disconnect();
    const current = view.value;
    if (current && pending.value) {
      void api.decideInstall(current.installId, { action: 'cancel', expectedRevision: current.revision }, target).catch(() => undefined);
    }
  });
  return { view, busy, connected, failed, pending, start, decide, reconnect };
}
