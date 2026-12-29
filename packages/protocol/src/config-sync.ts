import { z } from "zod";

export const ConfigSyncDirectionSchema = z.enum(["import", "export"]);

export const ConfigSyncProgramSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(120),
  directoryName: z.string().trim().min(1).max(120),
});

export const ConfigSyncPrimaryFolderSchema = z.object({
  localFolderId: z.string().trim().min(1).max(120).optional(),
  path: z.string().min(1).max(4096),
});

export const ConfigSyncRequestSchema = z.object({
  // Compatibility for v0.0.84: older panels only send the relative workspace folder.
  expectedPrimaryFolder: ConfigSyncPrimaryFolderSchema.optional(),
  direction: ConfigSyncDirectionSchema,
  programIds: z.array(z.string().trim().min(1).max(120)).min(1).max(20)
    .refine((ids) => new Set(ids).size === ids.length, "Config sync program ids must be unique."),
  workspaceFolder: z.string().trim().min(1).max(1000),
});

export const ConfigSyncPreferencesSchema = z.object({
  import: z.string().trim().min(1).max(1000).default("."),
  export: z.string().trim().min(1).max(1000).default("."),
});

export const ConfigSyncStateSchema = z.object({
  programs: z.array(ConfigSyncProgramSchema),
  preferences: ConfigSyncPreferencesSchema,
});

export const ConfigSyncItemResultSchema = z.object({
  id: z.string().trim().min(1).max(120),
  type: z.enum(["file", "dir"]),
  projectPath: z.string().trim().min(1).max(1000),
  containerPath: z.string().trim().min(1).max(1000),
  source: z.string().trim().min(1).max(4096),
  target: z.string().trim().min(1).max(4096),
  status: z.enum(["copied", "skipped_missing_source", "failed"]),
  error: z.string().trim().max(4096).optional(),
});

export const ConfigSyncProgramResultSchema = z.object({
  preset: z.object({
    id: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(120),
    projectRoot: z.string().trim().min(1).max(1000),
  }),
  direction: ConfigSyncDirectionSchema,
  items: z.array(ConfigSyncItemResultSchema).max(100),
});

export const ConfigSyncBatchResultSchema = z.object({
  direction: ConfigSyncDirectionSchema,
  workspaceFolder: z.string().trim().min(1).max(1000),
  programs: z.array(ConfigSyncProgramResultSchema).min(1).max(20),
});

export type ConfigSyncDirection = z.infer<typeof ConfigSyncDirectionSchema>;
export type ConfigSyncProgram = z.infer<typeof ConfigSyncProgramSchema>;
export type ConfigSyncRequest = z.infer<typeof ConfigSyncRequestSchema>;
export type ConfigSyncPreferences = z.infer<typeof ConfigSyncPreferencesSchema>;
export type ConfigSyncState = z.infer<typeof ConfigSyncStateSchema>;

export type ConfigSyncItemResult = z.infer<typeof ConfigSyncItemResultSchema>;
export type ConfigSyncProgramResult = z.infer<typeof ConfigSyncProgramResultSchema>;
export type ConfigSyncBatchResult = z.infer<typeof ConfigSyncBatchResultSchema>;
