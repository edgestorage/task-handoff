import type {
  ThMiniAppCapability,
  ThMiniAppEngineCapability,
  ThMiniAppExecutorLimits,
  ThMiniAppHostCallFrame,
  ThMiniAppMethodDescriptor,
} from "@task-handoff/th-mini-app-protocol";
import type { ThMiniAppLoadedBackendPackage } from "./package.ts";

export type ThMiniAppExecutorInvokeRequest = {
  requestId: string;
  appId: string;
  revision: number;
  backend: ThMiniAppLoadedBackendPackage;
  method: ThMiniAppMethodDescriptor;
  input: unknown;
  capabilities: readonly ThMiniAppCapability[];
  limits: ThMiniAppExecutorLimits;
  stderr?(line: string): void;
  signal?: AbortSignal;
  hostCall(call: ThMiniAppHostCallFrame, signal?: AbortSignal): Promise<unknown>;
};

export type ThMiniAppExecutorInvokeResult =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string; path?: string; retryable?: boolean } };

export interface ThMiniAppExecutorAdapter {
  readonly engine: string;
  readonly abiVersion: number;
  probe(): Promise<ThMiniAppEngineCapability>;
  invoke(request: ThMiniAppExecutorInvokeRequest): Promise<ThMiniAppExecutorInvokeResult>;
  dispose?(): Promise<void>;
}
