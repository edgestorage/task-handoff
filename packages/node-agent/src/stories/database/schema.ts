import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { StoryAutomationPolicy, StoryAutomationRun, StoryAutomationSchedule, StoryDecisionExpiredReason, StoryDecisionOption, StorySessionPreset } from "@task-handoff/protocol/stories";
import type { StoryAutomationExecutionInput } from "./records.ts";

export const migrationLedger = sqliteTable("na_migration_ledger", {
  id: text("id").primaryKey(),
  checksum: text("checksum").notNull(),
  appliedAt: text("applied_at").notNull(),
  details: text("details", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
});

export const stories = sqliteTable("na_stories", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  archivedAt: text("archived_at"),
  maxIdleAiSessions: integer("max_idle_ai_sessions").notNull().default(5),
  maxVisibleDocuments: integer("max_visible_documents").notNull().default(5),
  nextDocumentSequence: integer("next_document_sequence").notNull().default(1),
  agentToolsContent: integer("agent_tools_content", { mode: "boolean" }).notNull().default(true),
  agentToolsActions: integer("agent_tools_actions", { mode: "boolean" }).notNull().default(false),
  agentToolsAutomations: integer("agent_tools_automations", { mode: "boolean" }).notNull().default(false),
  agentToolsAiSessions: integer("agent_tools_ai_sessions", { mode: "boolean" }).notNull().default(false),
  agentToolsDecisions: integer("agent_tools_decisions", { mode: "boolean" }).notNull().default(false),
  agentToolsThMiniApps: integer("agent_tools_th_mini_apps", { mode: "boolean" }).notNull().default(false),
}, (table) => [
  check("na_stories_max_idle_check", sql`${table.maxIdleAiSessions} BETWEEN 1 AND 50`),
  check("na_stories_max_visible_documents_check", sql`${table.maxVisibleDocuments} BETWEEN 1 AND 500`),
  check("na_stories_next_document_sequence_check", sql`${table.nextDocumentSequence} > 0`),
  check("na_stories_agent_tools_content_check", sql`${table.agentToolsContent} IN (0, 1)`),
  check("na_stories_agent_tools_actions_check", sql`${table.agentToolsActions} IN (0, 1)`),
  check("na_stories_agent_tools_automations_check", sql`${table.agentToolsAutomations} IN (0, 1)`),
  check("na_stories_agent_tools_ai_sessions_check", sql`${table.agentToolsAiSessions} IN (0, 1)`),
  check("na_stories_agent_tools_decisions_check", sql`${table.agentToolsDecisions} IN (0, 1)`),
  check("na_stories_agent_tools_th_mini_apps_check", sql`${table.agentToolsThMiniApps} IN (0, 1)`),
  index("na_stories_created_idx").on(table.createdAt),
]);

export const storyContextSettings = sqliteTable("na_story_context_settings", {
  storyId: text("story_id").primaryKey().notNull().references(() => stories.id, { onDelete: "cascade" }),
  appendedPrompt: text("appended_prompt").notNull().default(""),
  revision: integer("revision").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  check("na_story_context_settings_revision_check", sql`${table.revision} >= 0`),
]);

export const storyContextProjects = sqliteTable("na_story_context_projects", {
  storyId: text("story_id").notNull().references(() => stories.id, { onDelete: "cascade" }),
  folderId: text("folder_id").notNull(),
  displayOrder: integer("display_order").notNull(),
}, (table) => [
  primaryKey({ columns: [table.storyId, table.folderId] }),
  uniqueIndex("na_story_context_projects_order_uq").on(table.storyId, table.displayOrder),
  index("na_story_context_projects_story_idx").on(table.storyId, table.displayOrder),
  check("na_story_context_projects_order_check", sql`${table.displayOrder} >= 0`),
]);

export const decisions = sqliteTable("na_story_decisions", {
  id: text("id").primaryKey(),
  storyId: text("story_id").notNull().references(() => stories.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  turnId: text("turn_id"),
  question: text("question").notNull(),
  options: text("options_json", { mode: "json" }).$type<StoryDecisionOption[]>().notNull().default([]),
  allowFreeText: integer("allow_free_text", { mode: "boolean" }).notNull().default(true),
  context: text("context"),
  status: text("status", { enum: ["pending", "decided", "cancelled", "expired"] }).notNull(),
  revision: integer("revision").notNull(),
  response: text("response"),
  selectedOptionId: text("selected_option_id"),
  decidedTurnId: text("decided_turn_id"),
  expiredReason: text("expired_reason_json", { mode: "json" }).$type<StoryDecisionExpiredReason>(),
  // node-agent 私有续接账本，不进入公共 StoryDecision 投影。
  resumeState: text("resume_state", { enum: ["resuming"] }),
  resumeAttemptedAt: text("resume_attempted_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  decidedAt: text("decided_at"),
}, (table) => [
  uniqueIndex("na_story_decisions_session_turn_uq").on(table.storyId, table.sessionId, table.turnId).where(sql`${table.turnId} IS NOT NULL`),
  index("na_story_decisions_story_idx").on(table.storyId, table.createdAt),
  index("na_story_decisions_session_idx").on(table.sessionId, table.status),
  check("na_story_decisions_revision_check", sql`${table.revision} >= 1`),
  check("na_story_decisions_allow_free_text_check", sql`${table.allowFreeText} IN (0, 1)`),
]);

export const actions = sqliteTable("na_story_actions", {
  storyId: text("story_id").notNull().references(() => stories.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  title: text("title").notNull(),
  promptTemplate: text("prompt_template").notNull(),
  targetInstanceId: text("target_instance_id"),
  sessionPreset: text("session_preset_json", { mode: "json" }).$type<StorySessionPreset>(),
  displayOrder: integer("display_order").notNull(),
}, (table) => [
  primaryKey({ columns: [table.storyId, table.id] }),
  index("na_story_actions_order_idx").on(table.storyId, table.displayOrder, table.id),
]);

export const documents = sqliteTable("na_story_documents", {
  storyId: text("story_id").notNull().references(() => stories.id, { onDelete: "cascade" }),
  storyPath: text("story_path").notNull(),
  title: text("title").notNull(),
  indexedSequence: integer("indexed_sequence").notNull(),
  displayOrder: integer("display_order").notNull(),
}, (table) => [
  primaryKey({ columns: [table.storyId, table.storyPath] }),
  uniqueIndex("na_story_documents_sequence_uq").on(table.storyId, table.indexedSequence),
  index("na_story_documents_page_idx").on(table.storyId, table.indexedSequence, table.storyPath),
  index("na_story_documents_display_idx").on(table.storyId, table.displayOrder, table.storyPath),
  check("na_story_documents_sequence_check", sql`${table.indexedSequence} > 0`),
]);

export const automations = sqliteTable("na_story_automations", {
  id: text("id").primaryKey(),
  storyId: text("story_id").notNull(),
  actionId: text("action_id").notNull(),
  schedule: text("schedule_json", { mode: "json" }).$type<StoryAutomationSchedule>().notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  policy: text("policy_json", { mode: "json" }).$type<StoryAutomationPolicy>().notNull(),
  scheduleAnchorAt: text("schedule_anchor_at").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  foreignKey({ columns: [table.storyId, table.actionId], foreignColumns: [actions.storyId, actions.id], name: "na_story_automations_action_fk" }).onDelete("restrict"),
  index("na_story_automations_story_idx").on(table.storyId),
  index("na_story_automations_enabled_idx").on(table.enabled),
]);

export const automationRuns = sqliteTable("na_story_automation_runs", {
  id: text("id").primaryKey(),
  automationId: text("automation_id").notNull().references(() => automations.id, { onDelete: "cascade" }),
  eventType: text("event_type", { enum: ["manual", "schedule"] }).notNull(),
  status: text("status", { enum: ["queued", "dispatching", "running", "completed", "failed", "skipped"] }).notNull(),
  scheduledFor: text("scheduled_for").notNull(),
  targetInstanceId: text("target_instance_id").notNull(),
  aiSessionId: text("ai_session_id"),
  error: text("error_json", { mode: "json" }).$type<NonNullable<StoryAutomationRun["error"]>>(),
  queuedAt: text("queued_at").notNull(),
  startedAt: text("started_at"),
  completedAt: text("completed_at"),
  executionKey: text("execution_key").notNull(),
  requestFingerprint: text("request_fingerprint").notNull(),
  senderControlPlaneId: text("sender_control_plane_id"),
  executionInput: text("execution_input_json", { mode: "json" }).$type<StoryAutomationExecutionInput>().notNull(),
}, (table) => [
  uniqueIndex("na_story_automation_runs_execution_key_uq").on(table.executionKey),
  index("na_story_automation_runs_automation_time_idx").on(table.automationId, table.queuedAt),
  index("na_story_automation_runs_status_idx").on(table.status, table.scheduledFor),
]);

export const fileMutations = sqliteTable("na_story_file_mutations", {
  id: text("id").primaryKey(),
  storyId: text("story_id").notNull().references(() => stories.id, { onDelete: "restrict" }),
  operation: text("operation", { enum: ["write", "rename", "delete"] }).notNull(),
  storyPath: text("story_path").notNull(),
  nextStoryPath: text("next_story_path"),
  title: text("title"),
  temporaryName: text("temporary_name"),
  backupName: text("backup_name"),
  phase: text("phase", { enum: ["receiving", "prepared", "files-staged", "database-committed", "cleanup"] }).notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("na_story_file_mutations_story_idx").on(table.storyId, table.createdAt)]);

export const deletionIntents = sqliteTable("na_story_deletion_intents", {
  storyId: text("story_id").primaryKey(),
  phase: text("phase", { enum: ["prepared", "files-staged", "database-committed", "cleanup"] }).notNull(),
  trashName: text("trash_name"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const assistantStories = sqliteTable("na_assistant_stories", {
  storyId: text("story_id").primaryKey().notNull().references(() => stories.id, { onDelete: "cascade", onUpdate: "cascade" }),
  targetInstanceId: text("target_instance_id").notNull(),
  cwdFolderId: text("cwd_folder_id").notNull(),
  hiddenAt: text("hidden_at"),
  revision: integer("revision").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  check("na_assistant_stories_revision_check", sql`${table.revision} > 0`),
  index("na_assistant_stories_target_instance_idx").on(table.targetInstanceId),
]);

export const assistantStoryDefaults = sqliteTable("na_assistant_story_defaults", {
  singletonKey: integer("singleton_key").primaryKey().notNull(),
  storyId: text("story_id").notNull().references(() => assistantStories.storyId, { onDelete: "cascade", onUpdate: "cascade" }),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  check("na_assistant_story_defaults_singleton_check", sql`${table.singletonKey} = 1`),
]);
