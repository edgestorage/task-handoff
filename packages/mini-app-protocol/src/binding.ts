import { z } from "zod";
import {
  MiniAppDigestSchema,
  MiniAppEngineIdSchema,
  MiniAppIdSchema,
  MiniAppProviderIdSchema,
  MiniAppRevisionSchema,
} from "./common.ts";

/**
 * Resolved exclusively by the authenticated host. None of these fields are
 * accepted from a frontend invoke request, manifest, or public response.
 */
export const MiniAppExecutionBindingSchema = z
  .object({
    appId: MiniAppIdSchema,
    revision: MiniAppRevisionSchema,
    backendDigest: MiniAppDigestSchema,
    providerId: MiniAppProviderIdSchema,
    /** Opaque host-side reference, such as a future cloud service code. */
    providerRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type MiniAppExecutionBinding = z.infer<typeof MiniAppExecutionBindingSchema>;

export const MiniAppExecutorIsolationSchema = z
  .object({
    available: z.boolean(),
    kind: z.string().trim().min(1).max(80),
    reason: z.string().trim().max(2000).optional(),
  })
  .strict();
export type MiniAppExecutorIsolation = z.infer<typeof MiniAppExecutorIsolationSchema>;

export const MiniAppEngineCapabilitySchema = z
  .object({
    engine: MiniAppEngineIdSchema,
    available: z.boolean(),
    abiVersions: z.array(z.number().int().positive()).max(32),
    isolation: MiniAppExecutorIsolationSchema,
  })
  .strict();
export type MiniAppEngineCapability = z.infer<typeof MiniAppEngineCapabilitySchema>;

export const MiniAppProviderProbeSchema = z
  .object({
    providerId: MiniAppProviderIdSchema,
    available: z.boolean(),
    engines: z.array(MiniAppEngineCapabilitySchema).max(32),
    reason: z.string().trim().max(2000).optional(),
  })
  .strict();
export type MiniAppProviderProbe = z.infer<typeof MiniAppProviderProbeSchema>;
