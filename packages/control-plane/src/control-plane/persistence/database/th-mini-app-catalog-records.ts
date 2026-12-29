import { z } from "zod";
import {
  ThMiniAppCatalogDocumentSchema,
  ThMiniAppCatalogSourceKindSchema,
  ThMiniAppCatalogSourceStatusSchema,
} from "@task-handoff/protocol/th-mini-app-catalog";

export const ThMiniAppCatalogSourceRecordSchema = z.object({
  id: z.string().trim().min(1).max(160),
  kind: ThMiniAppCatalogSourceKindSchema,
  url: z.string().url().max(4_096),
  enabled: z.boolean(),
  status: ThMiniAppCatalogSourceStatusSchema,
  lastAttemptAt: z.string().datetime({ offset: true }).optional(),
  lastSuccessAt: z.string().datetime({ offset: true }).optional(),
  lastError: z.string().max(2_000).optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type ThMiniAppCatalogSourceRecord = z.infer<typeof ThMiniAppCatalogSourceRecordSchema>;

export const ThMiniAppCatalogSnapshotRecordSchema = z.object({
  sourceId: z.string().trim().min(1).max(160),
  document: ThMiniAppCatalogDocumentSchema,
  fetchedAt: z.string().datetime({ offset: true }),
});
export type ThMiniAppCatalogSnapshotRecord = z.infer<typeof ThMiniAppCatalogSnapshotRecordSchema>;

export const ThMiniAppCatalogRevisionRecordSchema = z.object({
  scope: z.string().trim().min(1).max(160),
  revision: z.number().int().nonnegative(),
});
export type ThMiniAppCatalogRevisionRecord = z.infer<typeof ThMiniAppCatalogRevisionRecordSchema>;
