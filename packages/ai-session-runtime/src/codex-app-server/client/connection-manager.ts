import type { CodexAppServerClientOptions } from "./client";
import type { CodexAppServerClientLike, CodexThreadResumeOptions } from "./contract";
import type { CodexAppServerEvent, CodexThread } from "../protocol/types";

export type CodexAppServerConnection = {
  client: CodexAppServerClientLike;
  epoch: number;
};

/** Endpoint the manager connects to. Absent means "spawn a private stdio server". */
export type CodexAppServerConnectionTarget =
  | { transport: "unix"; socketPath: string }
  | { transport: "ws"; endpoint: string; tokenFile?: string };

type ConnectionState = "idle" | "connecting" | "ready" | "closing";

/** Stable identity for a target so a republished snapshot does not rebuild the client. */
function codexAppServerTargetKey(target?: CodexAppServerConnectionTarget) {
  if (!target) return "";
  return target.transport === "unix"
    ? `unix\u0000${target.socketPath}`
    : `ws\u0000${target.endpoint}\u0000${target.tokenFile ?? ""}`;
}

function codexAppServerClientOptions(target: CodexAppServerConnectionTarget): CodexAppServerClientOptions {
  return target.transport === "unix"
    ? { socketPath: target.socketPath }
    : { endpoint: target.endpoint, ...(target.tokenFile ? { tokenFile: target.tokenFile } : {}) };
}

type ConnectionManagerOptions = {
  injectedClient?: CodexAppServerClientLike;
  createClient: (options: CodexAppServerClientOptions) => CodexAppServerClientLike;
  onEvent: (event: CodexAppServerEvent, connection: CodexAppServerConnection) => void;
  onDisconnect?: (connection: CodexAppServerConnection) => void;
  onInvalidate?: (connection: CodexAppServerConnection) => void;
  threadResumeOptions?: (threadId: string) => CodexThreadResumeOptions | undefined;
  retryDelayMs?: number;
};

/** Owns the lifecycle of exactly one Codex app-server connection generation. */
export class CodexAppServerConnectionManager {
  private clientValue?: CodexAppServerClientLike;
  private targetValue?: CodexAppServerConnectionTarget;
  private commandValue?: string;
  private state: ConnectionState = "idle";
  private epochValue = 0;
  private retryAfter = 0;
  private startPromise?: Promise<CodexAppServerConnection>;
  private listeners?: {
    client: CodexAppServerClientLike;
    event: (event: CodexAppServerEvent) => void;
    disconnect: () => void;
  };
  private readonly subscribedThreadIds = new Set<string>();
  private readonly subscriptionAttempts = new Map<string, Promise<CodexThread | undefined>>();
  private readonly readinessAttempts = new Map<string, Promise<CodexAppServerClientLike>>();

  constructor(private readonly options: ConnectionManagerOptions) {
    if (options.injectedClient) {
      this.install(options.injectedClient, undefined);
    }
  }

  get client() {
    return this.clientValue;
  }

  get target() {
    return this.targetValue;
  }

  get epoch() {
    return this.epochValue;
  }

  /** Selects the desired endpoint, disposing an older endpoint atomically. */
  configure(target?: CodexAppServerConnectionTarget, command?: string) {
    if (this.options.injectedClient) {
      if (!this.clientValue) {
        this.install(this.options.injectedClient, undefined);
      }
      return this.current();
    }
    if (this.clientValue && codexAppServerTargetKey(this.targetValue) === codexAppServerTargetKey(target) && this.commandValue === command) {
      return this.current();
    }
    this.disposeCurrent();
    this.install(this.options.createClient({
      ...(target ? codexAppServerClientOptions(target) : {}),
      ...(command ? { command } : {}),
    }), target, command);
    return this.current();
  }

  current(): CodexAppServerConnection | undefined {
    return this.clientValue ? { client: this.clientValue, epoch: this.epochValue } : undefined;
  }

  /**
   * Returns the current generation only when it is already usable. Read-only
   * probes must not turn an idle transport back into a spawned shared process.
   */
  readyExisting(): CodexAppServerConnection | undefined {
    const connection = this.current();
    if (!connection || this.state !== "ready" || !this.generationWritable(connection)) return undefined;
    return connection;
  }

  isCurrent(connection: CodexAppServerConnection) {
    return connection.client === this.clientValue && connection.epoch === this.epochValue;
  }

  connectionFor(client: CodexAppServerClientLike) {
    return client === this.clientValue ? this.current() : undefined;
  }

  /** Records a thread created and subscribed by thread/start in this connection generation. */
  registerStartedThread(client: CodexAppServerClientLike, threadId: string) {
    const connection = this.connectionFor(client);
    if (!connection) return false;
    this.subscribedThreadIds.add(threadId);
    return true;
  }

  /** Records a thread subscribed by a direct resume on this connection generation. */
  markThreadSubscribed(client: CodexAppServerClientLike, threadId: string) {
    if (!this.connectionFor(client)) return false;
    this.subscribedThreadIds.add(threadId);
    return true;
  }

  /** Clears local subscription bookkeeping after a thread is unloaded or deleted. */
  forgetStartedThread(client: CodexAppServerClientLike, threadId: string) {
    if (!this.connectionFor(client)) return false;
    return this.subscribedThreadIds.delete(threadId);
  }

  canRetry() {
    return Date.now() >= this.retryAfter;
  }

  /** Starts the current generation once, sharing the in-flight initialization. */
  async ready(options: { respectRetry?: boolean } = {}) {
    const connection = this.current();
    if (!connection) {
      throw new Error("Codex app-server is not configured.");
    }
    if (this.state === "ready") {
      if (this.generationWritable(connection)) return connection;
      // The cached generation lost its transport without emitting disconnect
      // (e.g. a half-closed socket). Drop it so the caller reconnects instead of
      // handing out a client whose requests fail immediately with
      // "Codex app-server is not connected.".
      this.markUnhealthy(connection);
      throw new Error("Codex app-server is not connected.");
    }
    if (options.respectRetry && !this.canRetry()) {
      return undefined;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    // A disconnected generation has its listeners detached. Reattach only
    // when that same client is explicitly started again; this prevents late
    // events emitted by the dead socket from being accepted as current.
    if (!this.listeners || this.listeners.client !== connection.client) {
      this.attachListeners(connection.client, connection.epoch);
    }
    this.state = "connecting";
    const startPromise = connection.client.start().then(() => {
      if (!this.isCurrent(connection)) {
        throw new Error("Codex app-server connection changed while starting.");
      }
      this.state = "ready";
      this.retryAfter = 0;
      return connection;
    }).catch((error) => {
      if (this.isCurrent(connection)) {
        this.state = "idle";
        if (options.respectRetry) {
          this.retryAfter = Date.now() + (this.options.retryDelayMs ?? 30_000);
        }
      }
      throw error;
    }).finally(() => {
      if (this.startPromise === startPromise) {
        this.startPromise = undefined;
      }
    });
    this.startPromise = startPromise;
    return startPromise;
  }

  markUnhealthy(connection: CodexAppServerConnection) {
    if (!this.isCurrent(connection)) return;
    this.advanceGeneration();
    connection.client.stop();
  }

  private generationWritable(connection: CodexAppServerConnection) {
    const probe = connection.client.isConnected;
    return typeof probe !== "function" || probe.call(connection.client);
  }

  ensureThreadSubscribed(connection: CodexAppServerConnection, threadId: string) {
    const { client, epoch } = connection;
    if (!this.isCurrent(connection) || !client.resumeThread || this.subscribedThreadIds.has(threadId)) {
      return Promise.resolve(undefined);
    }
    const readiness = this.readinessAttempts.get(threadId);
    if (readiness) return readiness.then(() => undefined);
    const pending = this.subscriptionAttempts.get(threadId);
    if (pending) return pending;
    const attempt = client.resumeThread(threadId, this.options.threadResumeOptions?.(threadId)).then((thread) => {
      if (client === this.clientValue && epoch === this.epochValue) {
        this.subscribedThreadIds.add(threadId);
      }
      return thread;
    }).finally(() => {
      if (this.subscriptionAttempts.get(threadId) === attempt) {
        this.subscriptionAttempts.delete(threadId);
      }
    });
    this.subscriptionAttempts.set(threadId, attempt);
    return attempt;
  }

  /**
   * Ensures an existing thread is loaded in this exact connection generation.
   * `resumeOptions` overrides the stored-selection resume options; pass `null`
   * to load the thread with its own persisted settings. Callers that are about
   * to replace the selection (model switching) use `null` so a stored selection
   * the catalog has dropped cannot block the replacement.
   */
  async ensureThreadReady(
    connection: CodexAppServerConnection,
    threadId: string,
    resumeOptions?: CodexThreadResumeOptions | null,
    options: { requireSubscription?: boolean } = {},
  ) {
    if (!this.isCurrent(connection)) {
      throw new Error("Codex app-server connection changed before the thread could be resumed.");
    }
    if (this.subscribedThreadIds.has(threadId)) return connection.client;
    const subscription = this.subscriptionAttempts.get(threadId);
    if (subscription) {
      await subscription;
      if (!this.isCurrent(connection)) {
        throw new Error("Codex app-server connection changed while resuming the thread.");
      }
      return connection.client;
    }
    const requireSubscription = options.requireSubscription !== false;
    const readinessKey = `${requireSubscription ? "subscribed" : "ready"}\u0000${threadId}`;
    const pending = this.readinessAttempts.get(readinessKey);
    if (pending) return pending;
    const attempt = (async () => {
      const loadedThreadIds = await connection.client.listLoadedThreadIds();
      if (!this.isCurrent(connection)) {
        throw new Error("Codex app-server connection changed while checking the thread.");
      }
      const loaded = loadedThreadIds.includes(threadId);
      // A thread loaded by an earlier connection generation stays loaded in
      // the app-server, but subscriptions are per connection. Calls that need
      // live events (and the readiness contract itself) must resume through
      // this generation instead of trusting the loaded list alone.
      if (!loaded) {
        if (!connection.client.resumeThread) {
          throw new Error("Codex app-server does not support resuming an unloaded thread.");
        }
        await connection.client.resumeThread(threadId, this.resumeOptionsFor(threadId, resumeOptions));
      } else if (requireSubscription && connection.client.resumeThread) {
        await connection.client.resumeThread(threadId, this.resumeOptionsFor(threadId, resumeOptions));
      }
      if (!this.isCurrent(connection)) {
        throw new Error("Codex app-server connection changed while resuming the thread.");
      }
      if (!loaded || (requireSubscription && connection.client.resumeThread)) this.subscribedThreadIds.add(threadId);
      return connection.client;
    })().finally(() => {
      if (this.readinessAttempts.get(readinessKey) === attempt) {
        this.readinessAttempts.delete(readinessKey);
      }
    });
    this.readinessAttempts.set(readinessKey, attempt);
    return attempt;
  }

  private resumeOptionsFor(threadId: string, override: CodexThreadResumeOptions | null | undefined) {
    if (override !== undefined) return override ?? undefined;
    return this.options.threadResumeOptions?.(threadId);
  }

  stop() {
    this.disposeCurrent();
    this.retryAfter = 0;
  }

  private install(client: CodexAppServerClientLike, target?: CodexAppServerConnectionTarget, command?: string) {
    this.clientValue = client;
    this.targetValue = target;
    this.commandValue = command;
    this.state = "idle";
    this.epochValue += 1;
    this.attachListeners(client, this.epochValue);
  }

  private attachListeners(client: CodexAppServerClientLike, epoch: number) {
    const event = (value: CodexAppServerEvent) => {
      const connection = { client, epoch };
      if (this.isCurrent(connection)) {
        this.options.onEvent(value, connection);
      }
    };
    const disconnect = () => {
      const connection = { client, epoch };
      if (!this.isCurrent(connection)) return;
      this.advanceGeneration();
      this.options.onDisconnect?.(connection);
    };
    client.on("event", event);
    client.on("disconnect", disconnect);
    this.listeners = { client, event, disconnect };
  }

  private advanceGeneration() {
    const invalidated = this.current();
    this.state = "idle";
    this.retryAfter = Date.now() + (this.options.retryDelayMs ?? 30_000);
    this.startPromise = undefined;
    this.resetSubscriptions();
    this.detachListeners();
    this.epochValue += 1;
    if (invalidated) this.options.onInvalidate?.(invalidated);
  }

  private detachListeners() {
    const listeners = this.listeners;
    if (!listeners) return;
    listeners.client.off("event", listeners.event);
    listeners.client.off("disconnect", listeners.disconnect);
    this.listeners = undefined;
  }

  private disposeCurrent() {
    const client = this.clientValue;
    const invalidated = this.current();
    this.state = "closing";
    this.epochValue += 1;
    this.startPromise = undefined;
    this.detachListeners();
    this.resetSubscriptions();
    client?.stop();
    this.clientValue = undefined;
    this.targetValue = undefined;
    this.commandValue = undefined;
    this.state = "idle";
    if (invalidated) this.options.onInvalidate?.(invalidated);
  }

  private resetSubscriptions() {
    this.subscribedThreadIds.clear();
    this.subscriptionAttempts.clear();
    this.readinessAttempts.clear();
  }
}
