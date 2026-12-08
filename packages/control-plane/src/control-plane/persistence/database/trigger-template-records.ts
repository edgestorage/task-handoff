import { z } from "zod";
import { TriggerActionSchema, TriggerPolicySchema, TriggerSourceV2Schema } from "@task-handoff/protocol/triggers";

const TriggerTemplateIdentifierSchema = z.string().trim().min(1).max(160);

// Persisted Control Plane template metadata. templateId is the stable global
// identity; configHash/definitionHash is execution-definition version metadata
// and must never be used to aggregate templates.
export const ControlPlaneTriggerTemplateRecordSchema = z.object({
  id: TriggerTemplateIdentifierSchema,
  templateId: TriggerTemplateIdentifierSchema.optional(),
  configHash: z.string().trim().min(8).max(80),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).optional(),
  source: TriggerSourceV2Schema,
  action: TriggerActionSchema,
  policy: TriggerPolicySchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strip();

export type ControlPlaneTriggerTemplateRecord = z.infer<typeof ControlPlaneTriggerTemplateRecordSchema>;

export function normalizeTriggerTemplateRecord(record: ControlPlaneTriggerTemplateRecord) {
  const templateId = record.templateId ?? record.id;
  return ControlPlaneTriggerTemplateRecordSchema.parse({
    ...record,
    id: templateId,
    templateId,
  });
}
