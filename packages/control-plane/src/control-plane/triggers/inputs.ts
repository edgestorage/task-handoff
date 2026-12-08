import { ControlledInstanceSchema } from "@task-handoff/protocol/control-plane";
import { TriggerActionSchema, TriggerConfigSchema, TriggerPolicySchema, TriggerSourceV2Schema, TriggerTargetSchema } from "@task-handoff/protocol/triggers";
import { z } from "zod";

export const CreateControlPlaneTriggerSchema = z.object({ name: TriggerConfigSchema.shape.name, description: TriggerConfigSchema.shape.description, source: TriggerSourceV2Schema, action: TriggerActionSchema, policy: TriggerPolicySchema.partial().optional() });
export const UpdateControlPlaneTriggerSchema = CreateControlPlaneTriggerSchema;
export const ApplyControlPlaneTriggerSchema = z.object({ instanceIds: z.array(ControlledInstanceSchema.shape.id).min(1), target: TriggerTargetSchema, enabled: z.boolean().optional() });
export const BindAiSessionTriggerSchema = z.object({ configHash: TriggerConfigSchema.shape.configHash, enabled: z.boolean().optional() });
