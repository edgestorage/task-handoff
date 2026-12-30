import {
  ThMiniAppHttpFetchInputSchema,
  ThMiniAppHostCallInputSchemas,
  ThMiniAppProtocolError,
  ThMiniAppReadFileInputSchema,
  ThMiniAppReadFileResultSchema,
  ThMiniAppDirectoryPathInputSchema,
  ThMiniAppMkdirInputSchema,
  ThMiniAppRenameInputSchema,
  ThMiniAppWriteFileInputSchema,
  thMiniAppBackendPermission,
  type ThMiniAppBackendPermission,
  type ThMiniAppCapability,
  type ThMiniAppHostCallFrame,
  type ThMiniAppHostCallOperation,
  type ThMiniAppHttpFetchInput,
  type ThMiniAppHttpFetchResult,
} from "@task-handoff/th-mini-app-protocol";
import { NOOP_TH_MINI_APP_AUDIT_SINK, type ThMiniAppAuditSink } from "./audit.ts";
import { ThMiniAppFileView } from "./filesystem.ts";
import type { ThMiniAppStorageProvider } from "./storage.ts";

export interface ThMiniAppHttpProvider {
  fetch(input: ThMiniAppHttpFetchInput, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<ThMiniAppHttpFetchResult>;
}

export interface ThMiniAppAiProvider {
  listSessions(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
  readSession(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
  readTurn(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
  createSession(input: unknown, context: { appId: string; revision: number; signal?: AbortSignal }): Promise<unknown>;
}

export type ThMiniAppCapabilityEnvironment = {
  appId: string;
  revision: number;
  requestId: string;
  method: string;
  appRoot: string;
  workspaceRoot?: string;
  workspaceWritable?: boolean;
  /** Instance-wide file view. `/instance` maps to this root (the instance scope boundary). */
  instanceRoot?: string;
  instanceWritable?: boolean;
  dataRoot: string;
  storage?: ThMiniAppStorageProvider;
  http?: ThMiniAppHttpProvider;
  ai?: ThMiniAppAiProvider;
  audit?: ThMiniAppAuditSink;
  signal?: AbortSignal;
  /** Method-scoped grant. Omit to inspect every capability the host can provide. */
  allowedCapabilities?: readonly ThMiniAppCapability[];
  allowedOperations?: readonly ThMiniAppBackendPermission[];
};

function operationCapability(
  operation: ThMiniAppHostCallOperation,
  permission: ThMiniAppBackendPermission,
  views: { app: ThMiniAppFileView; workspace?: ThMiniAppFileView; instance?: ThMiniAppFileView; data: ThMiniAppFileView },
  input: unknown,
): ThMiniAppCapability | "app" {
  if (permission === "storage") return "storage";
  if (permission === "http") return "http.fetch";
  if (permission === "ai.read" || permission === "ai.write") return "ai";
  const pathInput = ThMiniAppHostCallInputSchemas[operation].parse(input) as { path?: string; from?: string; to?: string };
  const paths = [pathInput.path, pathInput.from, pathInput.to].filter((value): value is string => typeof value === "string");
  if (!paths.length) throw new ThMiniAppProtocolError("capability_denied", "A file operation must include a virtual path.");
  const requested = paths.map((value) => {
    if (value === "/app" || value.startsWith("/app/")) return "app" as const;
    if (value === "/workspace" || value.startsWith("/workspace/")) return "workspace" as const;
    if (value === "/instance" || value.startsWith("/instance/")) return "instance" as const;
    if (value === "/data" || value.startsWith("/data/")) return "data" as const;
    throw new ThMiniAppProtocolError("capability_denied", "The requested path is outside the capability roots.", { path: value });
  });
  if (requested.some((value) => value !== requested[0])) {
    throw new ThMiniAppProtocolError("capability_denied", "A file operation cannot cross capability roots.");
  }
  const write = permission === "fs.write";
  if (requested[0] === "app") {
    if (write) throw new ThMiniAppProtocolError("capability_denied", "The App package view is read-only.");
    return "app";
  }
  if (requested[0] === "data") return "storage";
  if (requested[0] === "instance") {
    if (!views.instance) throw new ThMiniAppProtocolError("capability_denied", "No instance file view is authorized for this App.");
    return write ? "workspace.write" : "workspace.read";
  }
  if (!views.workspace) throw new ThMiniAppProtocolError("capability_denied", "No workspace is authorized for this App.");
  return write ? "workspace.write" : "workspace.read";
}

export class ThMiniAppCapabilityBroker {
  readonly capabilities: readonly ThMiniAppCapability[];
  private readonly appView: ThMiniAppFileView;
  private readonly dataView: ThMiniAppFileView;
  private readonly workspaceView?: ThMiniAppFileView;
  private readonly instanceView?: ThMiniAppFileView;
  private readonly environment: ThMiniAppCapabilityEnvironment;
  private readonly audit: ThMiniAppAuditSink;

  constructor(environment: ThMiniAppCapabilityEnvironment) {
    this.environment = environment;
    this.audit = environment.audit || NOOP_TH_MINI_APP_AUDIT_SINK;
    this.appView = new ThMiniAppFileView({ virtualRoot: "/app", root: environment.appRoot, writable: false });
    this.dataView = new ThMiniAppFileView({ virtualRoot: "/data", root: environment.dataRoot, writable: true });
    this.workspaceView = environment.workspaceRoot
      ? new ThMiniAppFileView({ virtualRoot: "/workspace", root: environment.workspaceRoot, writable: environment.workspaceWritable === true })
      : undefined;
    this.instanceView = environment.instanceRoot
      ? new ThMiniAppFileView({ virtualRoot: "/instance", root: environment.instanceRoot, writable: environment.instanceWritable === true, followSymbolicLinks: true })
      : undefined;
    const capabilities: ThMiniAppCapability[] = [];
    const allowed = environment.allowedCapabilities ? new Set(environment.allowedCapabilities) : undefined;
    const canGrant = (capability: ThMiniAppCapability) => !allowed || allowed.has(capability);
    if (environment.storage && canGrant("storage")) capabilities.push("storage");
    if ((this.workspaceView || this.instanceView) && canGrant("workspace.read")) capabilities.push("workspace.read");
    if ((this.workspaceView?.writable || this.instanceView?.writable) && canGrant("workspace.write")) capabilities.push("workspace.write");
    if (environment.http && canGrant("http.fetch")) capabilities.push("http.fetch");
    if (environment.ai && canGrant("ai")) capabilities.push("ai");
    this.capabilities = Object.freeze(capabilities);
  }

  has(capability: ThMiniAppCapability) {
    return this.capabilities.includes(capability);
  }

  async call(call: ThMiniAppHostCallFrame): Promise<unknown> {
    const views = { app: this.appView, workspace: this.workspaceView, instance: this.instanceView, data: this.dataView };
    const operation = ThMiniAppHostCallInputSchemas[call.operation];
    if (!operation) throw new ThMiniAppProtocolError("capability_denied", "The host operation is not supported.");
    const input = operation.parse(call.input);
    const permission = thMiniAppBackendPermission(call.operation);
    const expected = operationCapability(call.operation, permission, views, input);
    if (call.capability !== expected) {
      this.record(call, "denied");
      throw new ThMiniAppProtocolError("capability_denied", "The host call capability does not match its operation.");
    }
    if (this.environment.allowedOperations && !this.environment.allowedOperations.includes(permission)) {
      this.record(call, "denied");
      throw new ThMiniAppProtocolError("capability_denied", `Permission ${permission} is not declared for this method.`);
    }
    if (expected !== "app" && !this.has(expected)) {
      this.record(call, "denied");
      throw new ThMiniAppProtocolError("capability_denied", `Capability ${expected} is not granted.`);
    }
    try {
      const result = await this.dispatch(call.operation, input as Record<string, unknown>, views);
      this.record(call, "allowed");
      return result;
    } catch (error) {
      this.record(call, "failed");
      if (error instanceof ThMiniAppProtocolError) throw error;
      throw new ThMiniAppProtocolError("provider_failed", "The host capability provider failed.", { cause: error });
    }
  }

  private async dispatch(
    operation: ThMiniAppHostCallOperation,
    input: Record<string, unknown>,
    views: { app: ThMiniAppFileView; workspace?: ThMiniAppFileView; instance?: ThMiniAppFileView; data: ThMiniAppFileView },
  ) {
    switch (operation) {
      case "fs.readFile": {
        const view = this.viewForPath(String(input.path), views);
        return ThMiniAppReadFileResultSchema.parse(view.readFile(ThMiniAppReadFileInputSchema.parse(input)));
      }
      case "fs.writeFile": {
        const view = this.viewForPath(String(input.path), views);
        return view.writeFile(ThMiniAppWriteFileInputSchema.parse(input));
      }
      case "fs.readdir": {
        const parsed = ThMiniAppDirectoryPathInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).readdir(parsed.path);
      }
      case "fs.stat": {
        const parsed = ThMiniAppDirectoryPathInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).stat(parsed.path);
      }
      case "fs.remove": {
        const parsed = ThMiniAppDirectoryPathInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).remove(parsed.path);
      }
      case "fs.mkdir": {
        const parsed = ThMiniAppMkdirInputSchema.parse(input);
        return this.viewForPath(parsed.path, views).mkdir(parsed.path, parsed.recursive);
      }
      case "fs.rename": {
        const parsed = ThMiniAppRenameInputSchema.parse(input);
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
        if (!this.environment.http) throw new ThMiniAppProtocolError("capability_denied", "http.fetch is not available.");
        return this.environment.http.fetch(ThMiniAppHttpFetchInputSchema.parse(input), {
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
        throw new ThMiniAppProtocolError("capability_denied", "The host operation is not supported.");
    }
  }

  private viewForPath(pathValue: string, views: { app: ThMiniAppFileView; workspace?: ThMiniAppFileView; instance?: ThMiniAppFileView; data: ThMiniAppFileView }) {
    if (pathValue === "/app" || pathValue.startsWith("/app/")) return views.app;
    if (pathValue === "/data" || pathValue.startsWith("/data/")) return views.data;
    if (views.workspace && (pathValue === "/workspace" || pathValue.startsWith("/workspace/"))) return views.workspace;
    if (views.instance && (pathValue === "/instance" || pathValue.startsWith("/instance/"))) return views.instance;
    throw new ThMiniAppProtocolError("capability_denied", "The requested path is outside the capability roots.", { path: pathValue });
  }

  private requireStorage() {
    if (!this.environment.storage) throw new ThMiniAppProtocolError("capability_denied", "storage is not available.");
    return this.environment.storage;
  }

  private requireAi() {
    if (!this.environment.ai) throw new ThMiniAppProtocolError("capability_denied", "ai is not available.");
    return this.environment.ai;
  }

  private aiContext() {
    return {
      appId: this.environment.appId,
      revision: this.environment.revision,
      ...(this.environment.signal ? { signal: this.environment.signal } : {}),
    };
  }

  private record(call: ThMiniAppHostCallFrame, outcome: "allowed" | "denied" | "failed") {
    this.audit.record({
      type: "th-mini-app.host-call",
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
