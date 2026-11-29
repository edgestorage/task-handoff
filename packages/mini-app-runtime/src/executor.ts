import type {
  MiniAppCapability,
  MiniAppEngineCapability,
  MiniAppExecutorLimits,
  MiniAppHostCallFrame,
  MiniAppMethodDescriptor,
} from "@task-handoff/mini-app-protocol";
import type { MiniAppLoadedBackendPackage } from "./package.ts";

export type MiniAppExecutorInvokeRequest = {
  requestId: string;
  appId: string;
  revision: number;
  backend: MiniAppLoadedBackendPackage;
  method: MiniAppMethodDescriptor;
  input: unknown;
  capabilities: readonly MiniAppCapability[];
  limits: MiniAppExecutorLimits;
  stderr?(line: string): void;
  signal?: AbortSignal;
  hostCall(call: MiniAppHostCallFrame, signal?: AbortSignal): Promise<unknown>;
};

export type MiniAppExecutorInvokeResult =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string; path?: string; retryable?: boolean } };

export interface MiniAppExecutorAdapter {
  readonly engine: string;
  readonly abiVersion: number;
  probe(): Promise<MiniAppEngineCapability>;
  invoke(request: MiniAppExecutorInvokeRequest): Promise<MiniAppExecutorInvokeResult>;
  dispose?(): Promise<void>;
}

