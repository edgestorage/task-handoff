import {
  MiniAppHttpFetchInputSchema,
  MiniAppHostCallInputSchemas,
  MiniAppProtocolError,
  MiniAppReadFileInputSchema,
  MiniAppReadFileResultSchema,
  MiniAppDirectoryPathInputSchema,
  MiniAppMkdirInputSchema,
  MiniAppRenameInputSchema,
  MiniAppWriteFileInputSchema,
  type MiniAppCapability,
  type MiniAppHostCallFrame,
  type MiniAppHostCallOperation,
  type MiniAppHttpFetchInput,
  type MiniAppHttpFetchResult,
} from "@task-handoff/mini-app-protocol";
import { NOOP_MINI_APP_AUDIT_SINK, type MiniAppAuditSink } from "./audit.ts";
import { MiniAppFileView } from "./filesystem.ts";
import type { MiniAppStorageProvider } from "./storage.ts";

export interface MiniAppHttpProvider {
  fetch(input: MiniAppHttpFetchInput, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<MiniAppHttpFetchResult>;
}

export interface MiniAppAiProvider {
  listSessions(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
  readSession(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
  readTurn(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
  createSession(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
}

export type MiniAppCapabilityEnvironment = {
  appId: string;
  revision: number;
  requestId: string;
  method: string;
  appRoot: string;
  workspaceRoot?: string;
  workspaceWritable?: boolean;
  dataRoot: string;
  storage?: MiniAppStorageProvider;
  http?: MiniAppHttpProvider;
  ai?: MiniAppAiProvider;
  audit?: MiniAppAuditSink;
  signal?: AbortSignal;
  /** Method-scoped grant. Omit to inspect every capability the host can provide. */
  allowedCapabilities?: readonly MiniAppCapability[];
};

function operationCapability(
  operation: MiniAppHostCallOperation,
  appId: string,
  revision: number,
  views: { app: MiniAppFileView; workspace?: MiniAppFileView; data: MiniAppFileView },
  input: unknown,
): MiniAppCapability | "app" {
  if (operation.startsWith("storage.")) return "storage";
  if (operation === "http.fetch") return "http.fetch";
  if (operation.startsWith("ai.")) return "ai";
  const pathInput = MiniAppHostCallInputSchemas[operation].parse(input) as { path?: string; from?: string; to?: string };
  const paths = [pathInput.path, pathInput.from, pathInput.to].filter((value): value is string => typeof value === "string");
  if (!paths.length) throw new MiniAppProtocolError("capability_denied", "A file operation must include a virtual path.");
  const requested = paths.map((value) => {
    if (value === "/app" || value.startsWith("/app/")) return "app" as const;
    if (value === "/workspace" || value.startsWith("/workspace/")) return "workspace" as const;
    if (value === "/data" || value.startsWith("/data/")) return "data" as const;
    throw new MiniAppProtocolError("capability_denied", "The requested path is outside the capability roots.", { path: value });
  });
  if (requested.some((value) => value !== requested[0])) {
    throw new MiniAppProtocolError("capability_denied", "A file operation cannot cross capability roots.");
  }
  const write = operation === "fs.writeFile" || operation === "fs.remove" || operation === "fs.mkdir" || operation === "fs.rename";
  if (requested[0] === "app") {
    if (write) throw new MiniAppProtocolError("capability_denied", "The App package view is read-only.");
    return "app";
  }
  if (requested[0] === "data") return "storage";
  if (!views.workspace) throw new MiniAppProtocolError("capability_denied", "No workspace is authorized for this App.");
  return write ? "workspace.write" : "workspace.read";
}

export class MiniAppCapabilityBroker {
  readonly capabilities: readonly MiniAppCapability[];
  private readonly appView: MiniAppFileView;
  private readonly dataView: MiniAppFileView;
  private readonly workspaceView?: MiniAppFileView;
  private readonly environment: MiniAppCapabilityEnvironment;
  private readonly audit: MiniAppAuditSink;

  constructor(environment: MiniAppCapabilityEnvironment) {
    this.environment = environment;
    this.audit = environment.audit || NOOP_MINI_APP_AUDIT_SINK;
    this.appView = new MiniAppFileView({ virtualRoot: "/app", root: environment.appRoot, writable: false });
    this.dataView = new MiniAppFileView({ virtualRoot: "/data", root: environment.dataRoot, writable: true });
    this.workspaceView = environment.workspaceRoot
      ? new MiniAppFileView({ virtualRoot: "/workspace", root: environment.workspaceRoot, writable: environment.workspaceWritable === true })
      : undefined;
    const capabilities: MiniAppCapability[] = [];
    const allowed = environment.allowedCapabilities ? new Set(environment.allowedCapabilities) : undefined;
    const canGrant = (capability: MiniAppCapability) => !allowed || allowed.has(capability);
    if (environment.storage && canGrant("storage")) capabilities.push("storage");
    if (this.workspaceView && canGrant("workspace.read")) capabilities.push("workspace.read");
    if (this.workspaceView?.writable && canGrant("workspace.write")) capabilities.push("workspace.write");
    if (environment.http && canGrant("http.fetch")) capabilities.push("http.fetch");
    if (environment.ai && canGrant("ai")) capabilities.push("ai");
    this.capabilities = Object.freeze(capabilities);
  }

  has(capability: MiniAppCapability) {
    return this.capabilities.includes(capability);
  }

  async call(call: MiniAppHostCallFrame): Promise<unknown> {
    const views = { app: this.appView, workspace: this.workspaceView, data: this.dataView };
    const operation = MiniAppHostCallInputSchemas[call.operation];
    if (!operation) throw new MiniAppProtocolError("capability_denied", "The host operation is not supported.");
    const input = operation.parse(call.input);
    const expected = operationCapability(call.operation, this.environment.appId, this.environment.revision, views, input);
    if (call.capability !== expected) {
      this.record(call, "denied");
      throw new MiniAppProtocolError("capability_denied", "The host call capability does not match its operation.");
    }
    if (expected !== "app" && !this.has(expected)) {
      this.record(call, "denied");
      throw new MiniAppProtocolError("capability_denied", `Capability ${expected} is not granted.`);
    }
    try {
      const result = await this.dispatch(call.operation, input as Record<string, unknown>, views);
      this.record(call, "allowed");
      return result;
    } catch (error) {
      this.record(call, "failed");
      if (error instanceof MiniAppProtocolError) throw error;
      throw new MiniAppProtocolError("provider_failed", "The host capability provider failed.", { cause: error });
    }
  }

  private async dispatch(
    operation: MiniAppHostCallOperation,
    input: Record<string, unknown>,
    views: { app: MiniAppFileView; workspace?: MiniAppFileView; data: MiniAppFileView },
  ) {
    switch (operation) {
      case "fs.readFile": {
        const view = this.viewForPath(String(input.path), views);
        return MiniAppReadFileResultSchema.parse(view.readFile(MiniAppReadFileInputSchema.parse(input)));
      }
      case "fs.writeFile": {
        const view = this.viewForPath(String(input.path), views);
        return view.writeFile(MiniAppWriteFileInputSchema.parse(input));
      }
      case "fs.readdir": {
        const parsed = MiniAppDirectoryPathInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).readdir(parsed.path);
      }
      case "fs.stat": {
        const parsed = MiniAppDirectoryPathInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).stat(parsed.path);
      }
      case "fs.remove": {
        const parsed = MiniAppDirectoryPathInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).remove(parsed.path);
      }
      case "fs.mkdir": {
        const parsed = MiniAppMkdirInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).mkdir(parsed.path, parsed.recursive);
      }
      case "fs.rename": {
        const parsed = MiniAppRenameInputSchema.parse(input);
        return this.viewForPath(parsed.from, views).rename(parsed.from, parsed.to);
      }
      case "storage.get":
        return this.requireStorage().get(this.environment.appId, String(input.key));
      case "storage.set":
        await this.requireStorage().set(this.environment.appId, String(input.key), input.value);
        return { stored: true };
      case "storage.delete":
        return { deleted: await this.requireStorage().delete(this.environment.appId, String(input.key)) };
      case "storage.keys":
        return this.requireStorage().keys(this.environment.appId);
      case "http.fetch": {
        if (!this.environment.http) throw new MiniAppProtocolError("capability_denied", "http.fetch is not available.");
        return this.environment.http.fetch(MiniAppHttpFetchInputSchema.parse(input), {
          appId: this.environment.appId,
          revision: this.environment.revision,
          ...(this.environment.signal ? { signal: this.environment.signal } : {}),
        });
      }
      case "ai.sessions.list":
        return this.requireAi().listSessions(input, this.aiContext());
      case "ai.sessions.read":
        return this.requireAi().readSession(input, this.aiContext());
      case "ai.sessions.turns.read":
        return this.requireAi().readTurn(input, this.aiContext());
      case "ai.sessions.create":
        return this.requireAi().createSession(input, this.aiContext());
      default:
        throw new MiniAppProtocolError("capability_denied", "The host operation is not supported.");
    }
  }

  private viewForPath(pathValue: string, views: { app: MiniAppFileView; workspace?: MiniAppFileView; data: MiniAppFileView }) {
    if (pathValue === "/app" || pathValue.startsWith("/app/")) return views.app;
    if (pathValue === "/data" || pathValue.startsWith("/data/")) return views.data;
    if (views.workspace && (pathValue === "/workspace" || pathValue.startsWith("/workspace/"))) return views.workspace;
    throw new MiniAppProtocolError("capability_denied", "The requested path is outside the capability roots.", { path: pathValue });
  }

  private requireStorage() {
    if (!this.environment.storage) throw new MiniAppProtocolError("capability_denied", "storage is not available.");
    return this.environment.storage;
  }

  private requireAi() {
    if (!this.environment.ai) throw new MiniAppProtocolError("capability_denied", "ai is not available.");
    return this.environment.ai;
  }

  private aiContext() {
    return {
      appId: this.environment.appId,
      revision: this.environment.revision,
      ...(this.environment.signal ? { signal: this.environment.signal } : {}),
    };
  }

  private record(call: MiniAppHostCallFrame, outcome: "allowed" | "denied" | "failed") {
    this.audit.record({
      type: "mini-app.host-call",
      appId: this.environment.appId,
      revision: this.environment.revision,
      requestId: this.environment.requestId,
      method: this.environment.method,
      capability: call.capability,
      operation: call.operation,
      outcome,
      at: new Date().toISOString(),
    });
  }
}
