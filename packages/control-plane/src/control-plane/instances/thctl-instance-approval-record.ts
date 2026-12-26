import { z } from "zod";

/**
 * A Control Plane's durable decision to connect to one managed instance.
 * Current role, resource scope, and instance capability are deliberately not
 * copied here; they are re-resolved before every connect and execution.
 */
export const ThctlInstanceApprovalRecordSchema = z.object({
  instanceId: z.string().trim().min(1),
  userId: z.string().trim().min(1),
  identityId: z.string().trim().min(1).optional(),
  devicePinId: z.string().trim().min(1).optional(),
  deviceSessionId: z.string().trim().min(1).optional(),
  approvedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).refine((record) => Boolean(record.identityId) !== Boolean(record.devicePinId) && Boolean(record.devicePinId) === Boolean(record.deviceSessionId), {
  message: "Exactly one approval identity is required.",
}).refine((record) => Date.parse(record.updatedAt) >= Date.parse(record.approvedAt), {
  path: ["updatedAt"],
  message: "updatedAt must not precede approvedAt.",
});

export type ThctlInstanceApprovalRecord = z.infer<typeof ThctlInstanceApprovalRecordSchema>;
