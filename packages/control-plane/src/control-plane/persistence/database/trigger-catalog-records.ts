import { z } from "zod";
import {
  SessionTriggerStateSchema,
  TriggerTargetSchema,
  TriggerTemplateSchema,
} from "@task-handoff/protocol/triggers";

const TriggerIdentifierSchema = z.string().trim().min(1).max(160);
const TriggerDefinitionHashSchema = z.string().trim().min(8).max(80);

export const TriggerTemplateMemberRecordSchema = z.object({
  instanceId: TriggerIdentifierSchema,
  sessionId: TriggerIdentifierSchema,
  sessionTriggerId: TriggerIdentifierSchema,
  templateId: TriggerIdentifierSchema,
  definitionHash: TriggerDefinitionHashSchema,
  state: SessionTriggerStateSchema,
  lifecycle: z.literal("template"),
  target: TriggerTargetSchema,
  instanceRevision: z.number().int().min(0),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strip();

export const TriggerSessionPresenceRecordSchema = z.object({
  instanceId: TriggerIdentifierSchema,
  sessionId: TriggerIdentifierSchema,
  active: z.boolean(),
  instanceRevision: z.number().int().min(0),
  updatedAt: z.string().datetime(),
}).strip();

export const TriggerInstanceCatalogRevisionRecordSchema = z.object({
  instanceId: TriggerIdentifierSchema,
  revision: z.number().int().min(0),
  updatedAt: z.string().datetime(),
}).strip();

// The template row remains after the editable template is deleted so catalog
// members can keep rendering their last-known definition. A snapshot without
// members is hidden by the service and may be left for a later cleanup.
export const TriggerTemplateSnapshotRecordSchema = z.object({
  templateId: TriggerIdentifierSchema,
  template: TriggerTemplateSchema,
  updatedAt: z.string().datetime(),
}).strip();

export const TriggerCatalogChangeKindSchema = z.enum(["template", "presence"]);
export const TriggerCatalogChangeActionSchema = z.enum(["upsert", "remove"]);

export const TriggerCatalogChangeRecordSchema = z.object({
  revision: z.number().int().min(0),
  sequence: z.number().int().min(0),
  kind: TriggerCatalogChangeKindSchema,
  action: TriggerCatalogChangeActionSchema,
  templateId: TriggerIdentifierSchema.optional(),
  instanceId: TriggerIdentifierSchema,
  sessionId: TriggerIdentifierSchema,
  sessionTriggerId: TriggerIdentifierSchema.optional(),
  createdAt: z.string().datetime(),
}).strip();

export type TriggerTemplateMemberRecord = z.infer<typeof TriggerTemplateMemberRecordSchema>;
export type TriggerSessionPresenceRecord = z.infer<typeof TriggerSessionPresenceRecordSchema>;
export type TriggerInstanceCatalogRevisionRecord = z.infer<typeof TriggerInstanceCatalogRevisionRecordSchema>;
export type TriggerTemplateSnapshotRecord = z.infer<typeof TriggerTemplateSnapshotRecordSchema>;
export type TriggerCatalogChangeRecord = z.infer<typeof TriggerCatalogChangeRecordSchema>;
export type TriggerCatalogChangeKind = z.infer<typeof TriggerCatalogChangeKindSchema>;
export type TriggerCatalogChangeAction = z.infer<typeof TriggerCatalogChangeActionSchema>;
