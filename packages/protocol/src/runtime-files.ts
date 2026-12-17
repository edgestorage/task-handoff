import { z } from "zod";
import { RepositoryFileKindSchema, RepositoryFileModeSchema, RepositoryPathKindSchema } from "./repository.ts";

export const RuntimeFilePathSchema = z.string().min(1).max(4096).refine((value) => !value.includes("\0"), "Runtime path must not contain NUL.");
export const RuntimeFileVersionSchema = z.string().min(16).max(160).regex(/^[a-zA-Z0-9_.:-]+$/);
export const RuntimeFileSnapshotIdSchema = z.string().min(16).max(160).regex(/^[a-zA-Z0-9_.:-]+$/);

export const RuntimeFileDirectoryEntrySchema = z.object({
  name: z.string().min(1).max(1024),
  path: RuntimeFilePathSchema,
  kind: RepositoryFileKindSchema,
  traversable: z.boolean(),
  editable: z.boolean(),
  size: z.number().int().nonnegative().optional(),
  mode: RepositoryFileModeSchema.optional(),
});
export const RuntimeFileDirectoryListingSchema = z.object({
  path: RuntimeFilePathSchema,
  entries: z.array(RuntimeFileDirectoryEntrySchema).max(10_000),
  snapshotId: RuntimeFileSnapshotIdSchema,
});
export const RuntimeFileDriveSchema = z.object({
  name: z.string().min(1).max(64),
  path: RuntimeFilePathSchema,
});
export const RuntimeFileDrivesSchema = z.object({
  drives: z.array(RuntimeFileDriveSchema).max(64),
});
export const RuntimeFileSearchEntrySchema = z.object({
  name: z.string().min(1).max(1024),
  path: RuntimeFilePathSchema,
  kind: RepositoryPathKindSchema,
});
export const RuntimeFileSearchResultSchema = z.object({
  entries: z.array(RuntimeFileSearchEntrySchema).max(200),
  truncated: z.boolean(),
});
export const RuntimeFileContentSchema = z.object({
  path: RuntimeFilePathSchema,
  content: z.string(),
  byteLength: z.number().int().nonnegative(),
  version: RuntimeFileVersionSchema,
  mode: RepositoryFileModeSchema,
});

export const RuntimeFileCreateRequestSchema = z.object({
  path: RuntimeFilePathSchema,
  content: z.string().default(""),
  expectedSnapshotId: RuntimeFileSnapshotIdSchema,
});
export const RuntimeFileWriteRequestSchema = z.object({
  path: RuntimeFilePathSchema,
  content: z.string(),
  expectedVersion: RuntimeFileVersionSchema,
  expectedSnapshotId: RuntimeFileSnapshotIdSchema,
});
export const RuntimeFileRenameRequestSchema = z.object({
  path: RuntimeFilePathSchema,
  destination: RuntimeFilePathSchema,
  expectedVersion: RuntimeFileVersionSchema,
  expectedSnapshotId: RuntimeFileSnapshotIdSchema,
});
export const RuntimeFileDeleteRequestSchema = z.object({
  path: RuntimeFilePathSchema,
  expectedVersion: RuntimeFileVersionSchema,
  expectedSnapshotId: RuntimeFileSnapshotIdSchema,
  confirm: z.literal(true),
});
export const RuntimeFileMutationResultSchema = z.object({
  file: RuntimeFileContentSchema.optional(),
  snapshotId: RuntimeFileSnapshotIdSchema,
});

export type RuntimeFilePath = z.infer<typeof RuntimeFilePathSchema>;
export type RuntimeFileDirectoryEntry = z.infer<typeof RuntimeFileDirectoryEntrySchema>;
export type RuntimeFileDirectoryListing = z.infer<typeof RuntimeFileDirectoryListingSchema>;
export type RuntimeFileDrive = z.infer<typeof RuntimeFileDriveSchema>;
export type RuntimeFileDrives = z.infer<typeof RuntimeFileDrivesSchema>;
export type RuntimeFileSearchResult = z.infer<typeof RuntimeFileSearchResultSchema>;
export type RuntimeFileContent = z.infer<typeof RuntimeFileContentSchema>;
export type RuntimeFileMutationResult = z.infer<typeof RuntimeFileMutationResultSchema>;
export type RuntimeFileCreateRequest = z.infer<typeof RuntimeFileCreateRequestSchema>;
export type RuntimeFileWriteRequest = z.infer<typeof RuntimeFileWriteRequestSchema>;
export type RuntimeFileRenameRequest = z.infer<typeof RuntimeFileRenameRequestSchema>;
export type RuntimeFileDeleteRequest = z.infer<typeof RuntimeFileDeleteRequestSchema>;
