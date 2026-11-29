import { z } from "zod";
import {
  ThMiniAppDigestSchema,
  ThMiniAppEngineIdSchema,
  ThMiniAppIdSchema,
  ThMiniAppProviderIdSchema,
  ThMiniAppRevisionSchema,
} from "./common.ts";

/**
 * Resolved exclusively by the authenticated host. None of these fields are
 * accepted from a frontend invoke request, manifest, or public response.
 */
export const ThMiniAppExecutionBindingSchema = z
  .object({
    appId: ThMiniAppIdSchema,
    revision: ThMiniAppRevisionSchema,
    backendDigest: ThMiniAppDigestSchema,
    providerId: ThMiniAppProviderIdSchema,
    /** Opaque host-side reference, such as a future cloud service code. */
    providerRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type ThMiniAppExecutionBinding = z.infer<typeof ThMiniAppExecutionBindingSchema>;

export const ThMiniAppExecutorIsolationSchema = z
  .object({
    available: z.boolean(),
    kind: z.string().trim().min(1).max(80),
    reason: z.string().trim().max(2000).optional(),
  })
  .strict();
export type ThMiniAppExecutorIsolation = z.infer<typeof ThMiniAppExecutorIsolationSchema>;

export const ThMiniAppEngineCapabilitySchema = z
  .object({
    engine: ThMiniAppEngineIdSchema,
    available: z.boolean(),
    abiVersions: z.array(z.number().int().positive()).max(32),
    isolation: ThMiniAppExecutorIsolationSchema,
  })
  .strict();
export type ThMiniAppEngineCapability = z.infer<typeof ThMiniAppEngineCapabilitySchema>;

export const ThMiniAppProviderProbeSchema = z
  .object({
    providerId: ThMiniAppProviderIdSchema,
    available: z.boolean(),
    engines: z.array(ThMiniAppEngineCapabilitySchema).max(32),
    reason: z.string().trim().max(2000).optional(),
  })
  .strict();
export type ThMiniAppProviderProbe = z.infer<typeof ThMiniAppProviderProbeSchema>;
