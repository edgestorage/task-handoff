import { z } from "zod";
import { instanceInspect, instanceInspectSchema, nodeInspect, nodeInspectSchema, overview, overviewSchema } from "./commands/topology.ts";
import {
  AiSessionUploadedAttachmentSchema,
  ControlPlaneAiSessionsSchema,
  ControlPlaneAppSessionsSchema,
  PublicModelRegistryEntrySchema,
  PublicModelRegistrySchema,
  type ControlPlaneClient,
} from "@task-handoff/control-plane-client";
import {
  ControlPlaneInstanceDirectoryEntrySchema,
  ControlPlaneInstanceDirectorySchema,
  ControlPlaneNodeDirectoryEntrySchema,
  ControlPlaneNodeDirectorySchema,
} from "@task-handoff/protocol/control-plane-directory";
import {
  AppManagementJobSchema,
  AppManagementSnapshotSchema,
  ControlledInstanceSchema,
  InstanceCreateResultSchema,
  InstanceDeleteResultSchema,
  ManagedAppUpdateCheckSchema,
} from "@task-handoff/protocol/control-plane";
import {
  AI_SESSION_TERMINAL_SNAPSHOT_DEFAULT_TAIL_LINES,
  AI_SESSION_TERMINAL_SNAPSHOT_MAX_TAIL_LINES,
  AiSessionActionCompatibleResponseSchema,
  AiSessionCloseResultSchema,
  AiSessionCommandResultSchema,
  AiSessionCreateResultSchema,
  AiSessionDetailReadSchema,
  AiSessionForkResultSchema,
  AiSessionHistoryListSchema,
  AiSessionMentionCatalogSchema,
  AiSessionMentionFileSearchSchema,
  AiSessionModelSelectionActionResponseSchema,
  AiSessionOpenAppResultSchema,
  AiSessionQueueMutationResponseSchema,
  AiSessionQueueSchema,
  AiSessionReadResultSchema,
  AiSessionReasoningEffortActionResponseSchema,
  AiSessionRenameResultSchema,
  AiSessionResumeResultSchema,
  AiSessionStoryActionResponseSchema,
  AiSessionTerminalSnapshotSchema,
  AiSessionTranscriptSchema,
  AiSessionTimelineSchema,
  AiSessionTurnBodyReadSchema,
  AiSessionTurnIndexReadSchema,
  AiSessionTurnTimelineSchema,
} from "@task-handoff/protocol/ai-sessions";
import { APP_TERMINAL_INPUT_MAX_BYTES, AppSessionAccessLeaseSchema, AppSessionAccessRevocationSchema, AppSessionLogsSchema, AppSessionRecordSchema, AppTerminalInputResultSchema } from "@task-handoff/protocol/app-sessions";
import { AppProfileListSchema, AppProfileSchema } from "@task-handoff/protocol/app-profiles";
import { CustomAppCatalogSchema, InstanceAppCatalogSchema } from "@task-handoff/protocol/app-catalog";
import { RepositoryAiSessionWorkspaceSchema } from "@task-handoff/protocol/repository";
import {
  ControlPlaneUserDetailSchema,
  ControlPlaneUserSessionSummarySchema,
  ControlPlaneUserSummarySchema,
} from "@task-handoff/protocol/control-plane-access";
import {
  StoryAutomationListSchema,
  StoryAutomationRunsSchema,
  StoryAutomationRunSchema,
  StoryAutomationStatusSchema,
  StoryContentListSchema,
  StoryContentPreviewSchema,
  StorySchema,
} from "@task-handoff/protocol/stories";
import { AssistantStorySnapshotSchema } from "@task-handoff/protocol/assistant-stories";
import { LocalAssistantStoryEntrySchema } from "@task-handoff/protocol/local-assistant-story";
import { EventWireEnvelopeSchema } from "@task-handoff/protocol/events";
import {
  ControlPlaneTriggerSchema,
  ControlPlaneTriggersSchema,
  TriggerConfigSchema,
  TriggerDeploymentSchema,
  TriggerRuntimeStateSchema,
} from "@task-handoff/protocol/triggers";
import { CliProfileSchema } from "./config.ts";
import type { CliHandler } from "./runtime.ts";
import {
  aiSessionApproval,
  aiSessionAttachment,
  aiSessionClose,
  aiSessionCommand,
  aiSessionCreate,
  aiSessionFork,
  aiSessionHistory,
  aiSessionInterrupt,
  aiSessionList,
  aiSessionMentionFiles,
  aiSessionMentions,
  aiSessionModel,
  aiSessionOpenApp,
  aiSessionOpenTerminal,
  aiSessionQueueEdit,
  aiSessionQueueList,
  aiSessionQueueRemove,
  aiSessionQueueReorder,
  aiSessionQueueRetry,
  aiSessionQueueSteer,
  aiSessionRead,
  aiSessionReasoning,
  aiSessionRename,
  aiSessionResume,
  aiSessionSend,
  aiSessionShow,
  aiSessionStory,
  aiSessionTimeline,
  aiSessionTurn,
  aiSessionTurnTimeline,
  aiSessionTurns,
  aiSessionUpload,
  aiSessionCheckout,
  aiSessionStoryContent,
  aiSessionStoryContentRead,
  aiSessionTranscript,
  aiSessionWorkspace,
} from "./commands/ai-session.ts";
import { appSessionAccess, appSessionList, appSessionLogs, appSessionRename, appSessionRestart, appSessionRevokeAccess, appSessionScreenshot, appSessionShow, appSessionStart, appSessionStop, appSessionTerminal, appSessionTerminalInput } from "./commands/app-session.ts";
import { appProfileCreate, appProfileList, appProfileRemove, appProfileRename, appProfileSetDefault } from "./commands/app-profile.ts";
import { eventsCommand } from "./commands/events.ts";
import { instanceAppCatalog, instanceAppCatalogCustom, instanceAppCatalogCustomUpdate, instanceAppCheckUpdate, instanceAppInstall, instanceAppJob, instanceAppList, instanceAppUninstall, instanceAppUpdate, instanceCreate, instanceDelete, instanceList, instanceRename, instanceRestart, instanceShow, instanceStart, instanceStop, instanceUpdate } from "./commands/instance.ts";
import { instanceExec, instanceShell } from "./commands/instance-shell.ts";
import { modelList, modelShow } from "./commands/model.ts";
import { nodeList, nodeRename, nodeShow } from "./commands/node.ts";
import { profileAdd, profileList, profileRemove, profileShow, profileTrust, profileUse } from "./commands/profile.ts";
import { loginCommand, logoutCommand, whoamiCommand } from "./commands/session.ts";
import { schemaCommand } from "./commands/schema.ts";
import {
  storyArchive,
  storyAssistantHide,
  storyAssistantShow,
  storyAssistantStatus,
  storyAssistantUpdate,
  storyAutomationCreate,
  storyAutomationDisable,
  storyAutomationEnable,
  storyAutomationList,
  storyAutomationRemove,
  storyAutomationRun,
  storyAutomationRuns,
  storyAutomationShow,
  storyAutomationUpdate,
  storyCreate,
  storyDocumentRemove,
  storyDocumentReorder,
  storyDocumentUpdate,
  storyList,
  storyRemove,
  storyRestore,
  storyShow,
  storyUpdate,
} from "./commands/story.ts";
import { triggerApply, triggerBind, triggerCreate, triggerList, triggerRemove, triggerRun, triggerShow, triggerUnbind, triggerUpdate } from "./commands/trigger.ts";
import { userList, userSessionRevoke, userSessions, userShow } from "./commands/user.ts";
import { skillInstall, skillStatus, skillUpdate } from "./commands/skill.ts";
import { nodeExtraLeaves, nodeJoinGroup } from "./contracts/node-extra.ts";
import { modelExtraLeaves, settingsGroups } from "./contracts/settings.ts";
import { userAccessLeaves } from "./contracts/access.ts";

import { emptyInput, group, inputOf, looseOutput } from "./contracts/definition.ts";
import type { CliArgument, CliGroup, CliLeaf } from "./contracts/definition.ts";
export type { CliArgument, CliGroup, CliLeaf, CliOption, CliStage } from "./contracts/definition.ts";
export { emptyInput, group, inputOf, leafId, looseOutput } from "./contracts/definition.ts";

const profileAddInput = inputOf({ origin: z.string(), label: z.string().optional() });
const profileLabelInput = inputOf({ label: z.string() });

const profileGroup = group("profile", "Manage Control Plane profiles", [
  {
    id: "profile add", group: "profile", name: "add", effect: "profile", stage: "A",
    summary: "Add a Control Plane profile and pin its identity fingerprint",
    args: [{ name: "origin", description: "Control Plane origin, for example https://control.example.com", required: true }],
    options: [{ flags: "--label <label>", description: "Profile label (defaults to the host name)" }],
    input: profileAddInput,
    output: CliProfileSchema,
    examples: ["thctl profile add https://control.example.com", "thctl profile add http://127.0.0.1:8787 --label local"],
    handler: profileAdd,
  },
  {
    id: "profile list", group: "profile", name: "list", stage: "A",
    summary: "List configured Control Plane profiles",
    input: emptyInput,
    output: z.array(CliProfileSchema.extend({ default: z.boolean() })),
    handler: profileList,
  },
  {
    id: "profile use", group: "profile", name: "use", effect: "profile", stage: "A",
    summary: "Set the default profile",
    args: [{ name: "label", description: "Profile label", required: true }],
    input: profileLabelInput,
    output: z.object({ defaultProfile: z.string() }),
    handler: profileUse,
  },
  {
    id: "profile show", group: "profile", name: "show", stage: "A",
    summary: "Show one profile, its pinned identity and local sign-in state",
    args: [{ name: "label", description: "Profile label (defaults to the selected profile)" }],
    input: inputOf({ label: z.string().optional() }),
    output: CliProfileSchema.extend({ signedIn: z.boolean(), sessionExpiresAt: z.string().optional() }),
    handler: profileShow,
  },
  {
    id: "profile remove", group: "profile", name: "remove", stage: "A", write: true,
    summary: "Remove a profile and its local credentials",
    args: [{ name: "label", description: "Profile label", required: true }],
    input: profileLabelInput,
    output: z.object({ label: z.string(), removed: z.boolean() }),
    handler: profileRemove,
  },
  {
    id: "profile trust", group: "profile", name: "trust", stage: "A", write: true,
    summary: "Re-pin the identity fingerprint of an existing profile after verifying it",
    args: [{ name: "label", description: "Profile label", required: true }],
    input: profileLabelInput,
    output: CliProfileSchema,
    handler: profileTrust,
  },
]);

const sessionGroup = group("auth", "Authenticate the CLI against a Control Plane", [
  {
    id: "login", group: "auth", name: "login", effect: "session", stage: "A",
    summary: "Authorize this CLI through the Control Plane web login",
    options: [{ flags: "--device", description: "Use the device authorization flow for machines without a browser" }],
    input: inputOf({ device: z.boolean().optional() }),
    output: z.object({ profile: z.string(), sessionId: z.string(), expiresAt: z.string(), loginMode: z.enum(["browser", "device"]) }),
    examples: ["thctl login", "thctl login --device --profile prod"],
    handler: loginCommand,
  },
  {
    id: "logout", group: "auth", name: "logout", effect: "session", stage: "A",
    summary: "Revoke the stored CLI session on the server and locally",
    input: emptyInput,
    output: z.object({ profile: z.string(), revoked: z.boolean() }),
    handler: logoutCommand,
  },
  {
    id: "whoami", group: "auth", name: "whoami", stage: "A",
    summary: "Show the signed-in user, profile and pinned Control Plane identity",
    input: emptyInput,
    output: z.looseObject({}),
    handler: whoamiCommand,
  },
], { flat: true });

const overviewGroup = group("overview", "Show visible resource topology", [{
  id: "overview", group: "overview", name: "overview", stage: "B",
  summary: "Show visible nodes and their instances in one compact snapshot",
  input: emptyInput, output: overviewSchema, handler: overview,
}], { flat: true });

const inspectTarget: CliArgument = { name: "target", description: "ID or exact, unique display name", required: true };
const instanceIdArg: CliArgument = { name: "instanceId", description: "Controlled instance ID", required: true };

const instanceGroup = group("instance", "Inspect and control instances", [
  {
    id: "instance list", group: "instance", name: "list", stage: "A",
    summary: "List controlled instances from the authoritative directory projection",
    options: [{ flags: "--node <nodeId>", description: "Only instances on this node" }],
    input: inputOf({ node: z.string().optional() }),
    output: ControlPlaneInstanceDirectorySchema,
    handler: instanceList,
  },
  {
    id: "instance show", group: "instance", name: "show", stage: "A",
    summary: "Show one controlled instance from the authoritative directory projection",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: ControlPlaneInstanceDirectoryEntrySchema,
    handler: instanceShow,
  },
  {
    id: "instance inspect", group: "instance", name: "inspect", stage: "B",
    summary: "Inspect an instance and its node by instance ID or exact name",
    args: [inspectTarget], input: inputOf({ target: z.string() }), output: instanceInspectSchema, handler: instanceInspect,
  },
  {
    id: "instance shell", group: "instance", name: "shell", effect: "execute", stage: "A",
    summary: "Open an interactive shell inside a controlled instance",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: z.object({}),
    ownsProcessSignals: true,
    examples: ["thctl instance shell <instanceId>"],
    handler: instanceShell,
  },
  {
    id: "instance exec", group: "instance", name: "exec", effect: "execute", stage: "A",
    summary: "Execute one command inside a controlled instance with raw argv and streams",
    args: [
      instanceIdArg,
      { name: "command", description: "Remote argv after --", required: true, variadic: true },
    ],
    options: [{ flags: "--tty", description: "Allocate a PTY for the one-shot command" }],
    input: inputOf({ instanceId: z.string(), command: z.array(z.string()).min(1), tty: z.boolean().optional() }),
    output: z.object({}),
    ownsProcessSignals: true,
    examples: ["thctl instance exec <instanceId> -- whoami", "thctl instance exec <instanceId> --tty -- sh -lc 'printf hello'"],
    handler: instanceExec,
  },
  {
    id: "instance create", group: "instance", name: "create", stage: "B", write: true,
    summary: "Create a controlled instance from a JSON request body",
    options: [
      { flags: "--config <file>", description: "Instance create request JSON (Control Plane wire body)" },
      { flags: "--name <name>", description: "Override the instance display name" },
      { flags: "--node <nodeId>", description: "Override the target node" },
      { flags: "--start", description: "Set start: true (server default is false)" },
    ],
    input: inputOf({ config: z.string(), name: z.string().optional(), node: z.string().optional(), start: z.boolean().optional() }),
    output: InstanceCreateResultSchema,
    examples: [
      "thctl instance create --config ./instance.json --start",
      "thctl instance create --config ./instance.json --name demo --node node_x --dry-run",
    ],
    handler: instanceCreate,
  },
  {
    id: "instance delete", group: "instance", name: "delete", approvalProtocolRequired: true, stage: "B", write: true,
    summary: "Delete a controlled instance, optionally deleting its volumes",
    args: [instanceIdArg],
    options: [{ flags: "--volumes", description: "Also delete the instance's managed volumes (irreversible)" }],
    input: inputOf({ instanceId: z.string(), volumes: z.boolean().optional() }),
    output: InstanceDeleteResultSchema,
    examples: ["thctl instance delete <instanceId> --yes", "thctl instance delete <instanceId> --volumes --yes"],
    handler: instanceDelete,
  },
  {
    id: "instance start", group: "instance", name: "start", stage: "A", write: true,
    summary: "Start a controlled instance",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: z.object({ id: z.string(), status: z.string() }),
    handler: instanceStart,
  },
  {
    id: "instance stop", group: "instance", name: "stop", stage: "A", write: true,
    summary: "Stop a controlled instance",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: z.object({ id: z.string(), status: z.string() }),
    handler: instanceStop,
  },
  {
    id: "instance restart", group: "instance", name: "restart", stage: "A", write: true,
    summary: "Restart a controlled instance",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: z.object({ id: z.string(), status: z.string() }),
    handler: instanceRestart,
  },
  {
    id: "instance logs", group: "instance", name: "logs", stage: "C",
    summary: "Stream instance logs (planned with the events stream work)",
    args: [instanceIdArg],
    options: [{ flags: "--follow", description: "Keep streaming new log lines" }],
    input: inputOf({ instanceId: z.string(), follow: z.boolean().optional() }),
    output: looseOutput, outputPinned: false, outputMode: "json-lines",
  },
  {
    id: "instance rename", group: "instance", name: "rename", stage: "B", write: true,
    summary: "Rename a controlled instance",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "name", description: "New display name", required: true },
    ],
    input: inputOf({ instanceId: z.string(), name: z.string() }),
    output: z.object({ id: z.string(), name: z.string() }),
    handler: instanceRename,
  },
  {
    id: "instance update", group: "instance", name: "update", stage: "B", write: true,
    summary: "Update instance settings from a JSON request body",
    args: [instanceIdArg],
    options: [{ flags: "--config <file>", description: "Instance update request JSON (Control Plane wire body)" }],
    input: inputOf({ instanceId: z.string(), config: z.string() }),
    output: ControlledInstanceSchema,
    examples: ["thctl instance update <instanceId> --config ./instance-settings.json"],
    handler: instanceUpdate,
  },
  {
    id: "instance app list", group: "instance", name: "app list", stage: "B",
    summary: "List managed apps and their install state on an instance",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: AppManagementSnapshotSchema,
    handler: instanceAppList,
  },
  {
    id: "instance app install", group: "instance", name: "app install", stage: "B", write: true,
    summary: "Install a managed app (asynchronous job)",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
    ],
    options: [
      { flags: "--request-id <requestId>", description: "Client request ID for idempotency (defaults to a random UUID)" },
      { flags: "--wait", description: "Poll the job until it reaches a terminal state" },
      { flags: "--logs", description: "Append the job log tail to the output" },
    ],
    input: inputOf({ instanceId: z.string(), appId: z.string(), requestId: z.string().optional(), wait: z.boolean().optional(), logs: z.boolean().optional() }),
    output: AppManagementJobSchema,
    examples: ["thctl instance app install <instanceId> codex --wait", "thctl instance app install <instanceId> codex --json"],
    handler: instanceAppInstall,
  },
  {
    id: "instance app uninstall", group: "instance", name: "app uninstall", stage: "B", write: true,
    summary: "Uninstall a managed app (asynchronous job)",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
    ],
    options: [
      { flags: "--request-id <requestId>", description: "Client request ID for idempotency (defaults to a random UUID)" },
      { flags: "--wait", description: "Poll the job until it reaches a terminal state" },
      { flags: "--logs", description: "Append the job log tail to the output" },
    ],
    input: inputOf({ instanceId: z.string(), appId: z.string(), requestId: z.string().optional(), wait: z.boolean().optional(), logs: z.boolean().optional() }),
    output: AppManagementJobSchema,
    handler: instanceAppUninstall,
  },
  {
    id: "instance app update", group: "instance", name: "app update", stage: "B", write: true,
    summary: "Update a managed app to the latest version from its built-in recipe (asynchronous job)",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
    ],
    options: [
      { flags: "--request-id <requestId>", description: "Client request ID for idempotency (defaults to a random UUID)" },
      { flags: "--wait", description: "Poll the job until it reaches a terminal state" },
      { flags: "--logs", description: "Append the job log tail to the output" },
    ],
    input: inputOf({ instanceId: z.string(), appId: z.string(), requestId: z.string().optional(), wait: z.boolean().optional(), logs: z.boolean().optional() }),
    output: AppManagementJobSchema,
    examples: ["thctl instance app update <instanceId> codex --wait", "thctl instance app update <instanceId> codex --json"],
    handler: instanceAppUpdate,
  },
  {
    id: "instance app check-update", group: "instance", name: "app check-update", effect: "probe", stage: "B",
    summary: "Check whether a managed app has an available update (read-only)",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appId: z.string() }),
    output: ManagedAppUpdateCheckSchema,
    examples: ["thctl instance app check-update <instanceId> codex", "thctl instance app check-update <instanceId> codex --json"],
    handler: instanceAppCheckUpdate,
  },
  {
    id: "instance app job", group: "instance", name: "app job", stage: "B",
    summary: "Show an app install/update/uninstall job",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "jobId", description: "App management job ID", required: true },
    ],
    options: [
      { flags: "--wait", description: "Poll the job until it reaches a terminal state" },
      { flags: "--logs", description: "Append the job log tail to the output" },
    ],
    input: inputOf({ instanceId: z.string(), jobId: z.string(), wait: z.boolean().optional(), logs: z.boolean().optional() }),
    output: AppManagementJobSchema,
    handler: instanceAppJob,
  },
  {
    id: "instance app catalog", group: "instance", name: "app catalog", stage: "B",
    summary: "List launchable apps in the instance app catalog",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: InstanceAppCatalogSchema,
    handler: instanceAppCatalog,
  },
  {
    id: "instance app catalog custom", group: "instance", name: "app catalog custom", stage: "B",
    summary: "Show the instance custom app catalog",
    args: [instanceIdArg],
    input: inputOf({ instanceId: z.string() }),
    output: CustomAppCatalogSchema,
    handler: instanceAppCatalogCustom,
  },
  {
    id: "instance app catalog custom update", group: "instance", name: "app catalog custom update", stage: "B", write: true,
    summary: "Replace the instance custom app catalog from a JSON request body",
    args: [instanceIdArg],
    options: [{ flags: "--config <file>", description: "Custom app catalog JSON body: { \"items\": [...] }" }],
    input: inputOf({ instanceId: z.string(), config: z.string() }),
    output: CustomAppCatalogSchema,
    examples: ["thctl instance app catalog custom update <instanceId> --config ./custom-apps.json"],
    handler: instanceAppCatalogCustomUpdate,
  },
]);

const aiSessionGroup = group("ai-session", "Inspect and drive AI sessions", [
  {
    id: "ai-session list", group: "ai-session", name: "list", stage: "A",
    summary: "List AI sessions across visible instances",
    options: [{ flags: "--instance <instanceId>", description: "Only sessions of this instance" }],
    input: inputOf({ instance: z.string().optional() }),
    output: ControlPlaneAiSessionsSchema,
    handler: aiSessionList,
  },
  {
    id: "ai-session show", group: "ai-session", name: "show", stage: "A",
    summary: "Show one AI session projection",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string() }),
    output: AiSessionDetailReadSchema,
    handler: aiSessionShow,
  },
  {
    id: "ai-session history", group: "ai-session", name: "history", stage: "B",
    summary: "List provider session history for an instance",
    args: [{ name: "instanceId", description: "Controlled instance ID", required: true }],
    options: [{ flags: "--agent <agent>", description: "Restrict to one agent", repeatable: true }],
    input: inputOf({ instanceId: z.string(), agent: z.array(z.string()).optional() }),
    output: AiSessionHistoryListSchema,
    handler: aiSessionHistory,
  },
  {
    id: "ai-session turns", group: "ai-session", name: "turns", stage: "B",
    summary: "List turn index entries of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--revision <revision>", description: "Return not-modified when this revision already matches" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), revision: z.string().optional() }),
    output: AiSessionTurnIndexReadSchema,
    handler: aiSessionTurns,
  },
  {
    id: "ai-session turn", group: "ai-session", name: "turn", stage: "B",
    summary: "Show one turn body of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "turnId", description: "Turn ID", required: true },
    ],
    options: [{ flags: "--revision <revision>", description: "Return not-modified when this revision already matches" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), turnId: z.string(), revision: z.string().optional() }),
    output: AiSessionTurnBodyReadSchema,
    handler: aiSessionTurn,
  },
  {
    id: "ai-session timeline", group: "ai-session", name: "timeline", stage: "B",
    summary: "Show the conversation timeline of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string() }),
    output: AiSessionTimelineSchema,
    handler: aiSessionTimeline,
  },
  {
    id: "ai-session turn-timeline", group: "ai-session", name: "turn-timeline", stage: "B",
    summary: "Show the timeline of one AI session turn",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "turnId", description: "Turn ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), turnId: z.string() }),
    output: AiSessionTurnTimelineSchema,
    handler: aiSessionTurnTimeline,
  },
  {
    id: "ai-session create", group: "ai-session", name: "create", stage: "B", write: true,
    summary: "Create an AI session on an instance",
    args: [{ name: "instanceId", description: "Controlled instance ID", required: true }],
    options: [
      { flags: "--prompt <text>", description: "Initial prompt" },
      { flags: "--agent <agent>", description: "Agent kind (codex, claude, opencode)" },
      { flags: "--cwd-folder <cwdFolderId>", description: "Instance folder to run in" },
      { flags: "--story <storyId>", description: "Story to attach the session to" },
      { flags: "--permission-mode <ask|auto-review|full-access>", description: "Permission mode for the initial message" },
      { flags: "--reasoning <none|minimal|low|medium|high|xhigh|max|ultra>", description: "Reasoning effort for the session" },
      { flags: "--model-entity <modelEntityId>", description: "Model entity to start the session on" },
      { flags: "--model-name <modelName>", description: "Model display label or stable upstream name within the entity" },
      { flags: "--request-id <id>", description: "Client request ID for retry-safe creation" },
    ],
    input: inputOf({ instanceId: z.string(), prompt: z.string(), agent: z.string(), cwdFolder: z.string().optional(), story: z.string().optional(), permissionMode: z.string().optional(), reasoning: z.string().optional(), modelEntity: z.string().optional(), modelName: z.string().optional(), requestId: z.string().optional() }),
    output: AiSessionCreateResultSchema,
    handler: aiSessionCreate,
  },
  {
    id: "ai-session send", group: "ai-session", name: "send", stage: "B", write: true,
    summary: "Send a message to an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "message", description: "Message text", required: true },
    ],
    options: [
      { flags: "--mode <auto|queue|steer|immediate>", description: "Delivery mode" },
      { flags: "--permission-mode <ask|auto-review|full-access>", description: "Permission mode for this message" },
      { flags: "--attachment <attachmentId>", description: "Uploaded attachment ID to include (repeatable)", repeatable: true },
      { flags: "--reference <path>", description: "Skill, app or plugin reference to include (repeatable)", repeatable: true },
    ],
    input: inputOf({
      instanceId: z.string(),
      sessionId: z.string(),
      message: z.string(),
      mode: z.string().optional(),
      permissionMode: z.string().optional(),
      attachment: z.array(z.string()).optional(),
      reference: z.array(z.string()).optional(),
    }),
    output: AiSessionActionCompatibleResponseSchema,
    handler: aiSessionSend,
  },
  {
    id: "ai-session interrupt", group: "ai-session", name: "interrupt", stage: "B", write: true,
    summary: "Interrupt the active turn of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string() }),
    output: AiSessionActionCompatibleResponseSchema,
    handler: aiSessionInterrupt,
  },
  {
    id: "ai-session approval", group: "ai-session", name: "approval", stage: "B", write: true,
    summary: "Answer a pending approval request of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--decision <allow|deny|skip>", description: "Approval decision" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), decision: z.enum(["allow", "deny", "skip"]) }),
    output: AiSessionActionCompatibleResponseSchema,
    handler: aiSessionApproval,
  },
  {
    id: "ai-session resume", group: "ai-session", name: "resume", stage: "B", write: true,
    summary: "Resume a suspended AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string() }),
    output: AiSessionResumeResultSchema,
    handler: aiSessionResume,
  },
  {
    id: "ai-session read", group: "ai-session", name: "read", stage: "B", write: true,
    summary: "Mark an AI session as read",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string() }),
    output: AiSessionReadResultSchema,
    handler: aiSessionRead,
  },
  {
    id: "ai-session rename", group: "ai-session", name: "rename", stage: "B", write: true,
    summary: "Rename an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [
      { flags: "--title <title>", description: "New session title" },
      { flags: "--request-id <id>", description: "Client request ID for retry-safe rename" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), title: z.string(), requestId: z.string().optional() }),
    output: AiSessionRenameResultSchema,
    handler: aiSessionRename,
  },
  {
    id: "ai-session fork", group: "ai-session", name: "fork", stage: "B", write: true,
    summary: "Fork an AI session into a new session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [
      { flags: "--through-turn <turnId>", description: "Fork after this turn" },
      { flags: "--workspace <current|managed-worktree>", description: "Workspace mode for the fork" },
      { flags: "--request-id <id>", description: "Client request ID for retry-safe fork" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), throughTurn: z.string().optional(), workspace: z.string().optional(), requestId: z.string().optional() }),
    output: AiSessionForkResultSchema,
    handler: aiSessionFork,
  },
  {
    id: "ai-session close", group: "ai-session", name: "close", stage: "B", write: true,
    summary: "Close an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--request-id <id>", description: "Client request ID for retry-safe close" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), requestId: z.string().optional() }),
    output: AiSessionCloseResultSchema,
    handler: aiSessionClose,
  },
  {
    id: "ai-session story", group: "ai-session", name: "story", stage: "B", write: true,
    summary: "Attach an AI session to a Story or detach it",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [
      { flags: "--story <storyId>", description: "Story to attach the session to" },
      { flags: "--detach", description: "Remove the session from its Story" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), story: z.string().optional(), detach: z.boolean().optional() }),
    output: AiSessionStoryActionResponseSchema,
    handler: aiSessionStory,
  },
  {
    id: "ai-session open-app", group: "ai-session", name: "open-app", stage: "B", write: true,
    summary: "Open the app session of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--request-id <id>", description: "Client request ID for retry-safe open" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), requestId: z.string().optional() }),
    output: AiSessionOpenAppResultSchema,
    handler: aiSessionOpenApp,
  },
  {
    id: "ai-session open-terminal", group: "ai-session", name: "open-terminal", stage: "B", write: true,
    summary: "Open a terminal app session in the working directory of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--app <appId>", description: "Terminal app ID (defaults to terminal-tty)" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), app: z.string().optional() }),
    output: AppSessionRecordSchema,
    handler: aiSessionOpenTerminal,
  },
  {
    id: "ai-session command", group: "ai-session", name: "command", stage: "B", write: true,
    summary: "Run a provider command on an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "command", description: "Command name (review, rename, goal, compact)", required: true },
    ],
    options: [{ flags: "--argument <text>", description: "Command argument (thread name for rename; objective, pause, resume, clear, or budget for goal)" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), command: z.string(), argument: z.string().optional() }),
    output: AiSessionCommandResultSchema,
    handler: aiSessionCommand,
  },
  {
    id: "ai-session mentions", group: "ai-session", name: "mentions", stage: "B",
    summary: "List mention candidates (skills, plugins, apps, files) of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--kind <plugin|skill|file|directory|app>", description: "Only show candidates of this kind" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), kind: z.string().optional() }),
    output: AiSessionMentionCatalogSchema,
    handler: aiSessionMentions,
  },
  {
    id: "ai-session mentions files", group: "ai-session", name: "mentions files", stage: "B",
    summary: "Search files and directories relative to the session working directory",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "query", description: "Search query (defaults to no filter)" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), query: z.string().optional() }),
    output: AiSessionMentionFileSearchSchema,
    handler: aiSessionMentionFiles,
  },
  {
    id: "ai-session upload", group: "ai-session", name: "upload", stage: "B", write: true,
    summary: "Upload a local file as a draft message attachment",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "file", description: "Local file to upload", required: true },
    ],
    options: [
      { flags: "--name <name>", description: "Attachment name (defaults to the file name)" },
      { flags: "--mime <mime>", description: "Attachment MIME type (defaults by extension)" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), file: z.string(), name: z.string().optional(), mime: z.string().optional() }),
    output: AiSessionUploadedAttachmentSchema,
    handler: aiSessionUpload,
  },
  {
    id: "ai-session attachment", group: "ai-session", name: "attachment", stage: "B",
    summary: "Download the content of a message attachment",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "messageId", description: "Message ID", required: true },
      { name: "attachmentId", description: "Attachment ID", required: true },
    ],
    options: [{ flags: "--output <file>", description: "Write to this file or directory (defaults to the attachment name)" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), messageId: z.string(), attachmentId: z.string(), output: z.string().optional() }),
    output: z.object({
      path: z.string(),
      size: z.number().int().nonnegative(),
      contentType: z.string().optional(),
    }),
    handler: aiSessionAttachment,
  },
  {
    id: "ai-session model", group: "ai-session", name: "model", stage: "B", write: true,
    summary: "Switch the model of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [
      { flags: "--entity <modelEntityId>", description: "Model entity ID" },
      { flags: "--name <modelName>", description: "Model display label or stable upstream name within the entity" },
      { flags: "--request-id <id>", description: "Client request ID for retry-safe switching" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), entity: z.string(), name: z.string(), requestId: z.string().optional() }),
    output: AiSessionModelSelectionActionResponseSchema,
    handler: aiSessionModel,
  },
  {
    id: "ai-session reasoning", group: "ai-session", name: "reasoning", stage: "B", write: true,
    summary: "Set the reasoning effort of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [
      { flags: "--effort <none|minimal|low|medium|high|xhigh|max|ultra>", description: "Reasoning effort" },
      { flags: "--request-id <id>", description: "Client request ID for retry-safe updates" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), effort: z.string(), requestId: z.string().optional() }),
    output: AiSessionReasoningEffortActionResponseSchema,
    handler: aiSessionReasoning,
  },
  {
    id: "ai-session queue list", group: "ai-session", name: "queue list", stage: "B",
    summary: "List queued messages of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string() }),
    output: AiSessionQueueSchema,
    handler: aiSessionQueueList,
  },
  {
    id: "ai-session queue steer", group: "ai-session", name: "queue steer", stage: "B", write: true,
    summary: "Steer a queued message into the active turn",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "queueId", description: "Queued message ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), queueId: z.string() }),
    output: AiSessionActionCompatibleResponseSchema,
    handler: aiSessionQueueSteer,
  },
  {
    id: "ai-session queue retry", group: "ai-session", name: "queue retry", stage: "B", write: true,
    summary: "Retry a failed queued message",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "queueId", description: "Queued message ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), queueId: z.string() }),
    output: AiSessionQueueMutationResponseSchema,
    handler: aiSessionQueueRetry,
  },
  {
    id: "ai-session queue remove", group: "ai-session", name: "queue remove", stage: "B", write: true,
    summary: "Remove a queued message",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "queueId", description: "Queued message ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), queueId: z.string() }),
    output: AiSessionQueueMutationResponseSchema,
    handler: aiSessionQueueRemove,
  },
  {
    id: "ai-session queue edit", group: "ai-session", name: "queue edit", stage: "B", write: true,
    summary: "Edit a queued message of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "queueId", description: "Queued message ID", required: true },
    ],
    options: [
      { flags: "--message <text>", description: "Replacement message text" },
      { flags: "--expected-revision <revision>", description: "Queue revision for optimistic concurrency (defaults to the current queue)" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), queueId: z.string(), message: z.string(), expectedRevision: z.string().optional() }),
    output: AiSessionQueueMutationResponseSchema,
    handler: aiSessionQueueEdit,
  },
  {
    id: "ai-session queue reorder", group: "ai-session", name: "queue reorder", stage: "B", write: true,
    summary: "Reorder queued messages of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [
      { flags: "--queue <queueId>", description: "Queued message ID in the new order", repeatable: true },
      { flags: "--expected-revision <revision>", description: "Queue revision for optimistic concurrency (defaults to the current queue)" },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), queue: z.array(z.string()).optional(), expectedRevision: z.string().optional() }),
    output: AiSessionQueueMutationResponseSchema,
    handler: aiSessionQueueReorder,
  },
  {
    id: "ai-session workspace", group: "ai-session", name: "workspace", stage: "B",
    summary: "Show the repository workspace and branch state an AI session would start from",
    args: [instanceIdArg],
    options: [{ flags: "--cwd-folder <cwdFolderId>", description: "Instance folder to inspect" }],
    input: inputOf({ instanceId: z.string(), cwdFolder: z.string().optional() }),
    output: RepositoryAiSessionWorkspaceSchema,
    handler: aiSessionWorkspace,
  },
  {
    id: "ai-session checkout", group: "ai-session", name: "checkout", stage: "B", write: true,
    summary: "Check out a branch in the repository workspace used by new AI sessions",
    args: [instanceIdArg],
    options: [
      { flags: "--branch <branch>", description: "Branch to check out" },
      { flags: "--cwd-folder <cwdFolderId>", description: "Instance folder that owns the workspace" },
    ],
    input: inputOf({ instanceId: z.string(), branch: z.string(), cwdFolder: z.string().optional() }),
    output: RepositoryAiSessionWorkspaceSchema,
    examples: ["thctl ai-session checkout <instanceId> --branch feature/demo"],
    handler: aiSessionCheckout,
  },
  {
    id: "ai-session transcript", group: "ai-session", name: "transcript", stage: "B",
    summary: "Read the provider transcript tail of an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--tail <lines>", description: "Number of trailing lines to return (1..1000, default 200)" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), tail: z.number().optional() }),
    output: AiSessionTranscriptSchema,
    handler: aiSessionTranscript,
  },
  {
    id: "ai-session story-content", group: "ai-session", name: "story-content", stage: "B",
    summary: "List the Story documents of an AI session (read-only)",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string() }),
    output: z.object({ storyId: z.string(), documents: StoryContentListSchema.shape.documents }),
    handler: aiSessionStoryContent,
  },
  {
    id: "ai-session story-content read", group: "ai-session", name: "story-content read", stage: "B",
    summary: "Read one Story document of an AI session (read-only)",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--path <storyPath>", description: "Story document path inside the Story" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), path: z.string() }),
    output: StoryContentPreviewSchema,
    examples: ["thctl ai-session story-content read <instanceId> <sessionId> --path docs/design.md"],
    handler: aiSessionStoryContentRead,
  },
]);

const appSessionGroup = group("app-session", "Inspect and control app sessions", [
  {
    id: "app-session list", group: "app-session", name: "list", stage: "B",
    summary: "List app sessions across visible instances",
    options: [{ flags: "--instance <instanceId>", description: "Only sessions of this instance" }],
    input: inputOf({ instance: z.string().optional() }),
    output: ControlPlaneAppSessionsSchema,
    handler: appSessionList,
  },
  {
    id: "app-session show", group: "app-session", name: "show", stage: "B",
    summary: "Show one app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string() }),
    output: AppSessionRecordSchema,
    handler: appSessionShow,
  },
  {
    id: "app-session start", group: "app-session", name: "start", stage: "B", write: true,
    summary: "Start an app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
    ],
    options: [{ flags: "--cwd-folder <cwdFolderId>", description: "Instance folder to launch in" }],
    input: inputOf({ instanceId: z.string(), appId: z.string(), cwdFolder: z.string().optional() }),
    output: AppSessionRecordSchema,
    handler: appSessionStart,
  },
  {
    id: "app-session stop", group: "app-session", name: "stop", stage: "B", write: true,
    summary: "Stop an app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string() }),
    output: AppSessionRecordSchema,
    handler: appSessionStop,
  },
  {
    id: "app-session rename", group: "app-session", name: "rename", stage: "B", write: true,
    summary: "Rename an app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
      { name: "title", description: "New session title", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string(), title: z.string() }),
    output: AppSessionRecordSchema,
    handler: appSessionRename,
  },
  {
    id: "app-session access", group: "app-session", name: "access", stage: "B", write: true,
    summary: "Create a terminal or VNC access lease for an app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string() }),
    output: AppSessionAccessLeaseSchema,
    handler: appSessionAccess,
  },
  {
    id: "app-session revoke-access", group: "app-session", name: "revoke-access", stage: "B", write: true,
    summary: "Revoke an app session access lease (read the token from stdin)",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string() }),
    output: AppSessionAccessRevocationSchema,
    secretInput: "stdin",
    examples: ["thctl app-session access <instanceId> <appSessionId> --json | jq -r .token | thctl app-session revoke-access <instanceId> <appSessionId> --token-stdin --yes"],
    handler: appSessionRevokeAccess,
  },
  {
    id: "app-session restart", group: "app-session", name: "restart", stage: "B", write: true,
    summary: "Restart an app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string() }),
    output: AppSessionRecordSchema,
    handler: appSessionRestart,
  },
  {
    id: "app-session logs", group: "app-session", name: "logs", stage: "B",
    summary: "Read the log files of an app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    options: [{ flags: "--max-bytes <bytes>", description: "Tail size per log file (1024..524288, default 65536)" }],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string(), maxBytes: z.number().optional() }),
    output: AppSessionLogsSchema,
    handler: appSessionLogs,
  },
  {
    id: "app-session terminal", group: "app-session", name: "terminal", stage: "B",
    summary: "Read a bounded plain-text snapshot of a TTY app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    options: [{
      flags: "--tail <lines>",
      description: `Trailing screen lines to return (1..${AI_SESSION_TERMINAL_SNAPSHOT_MAX_TAIL_LINES}, default ${AI_SESSION_TERMINAL_SNAPSHOT_DEFAULT_TAIL_LINES})`,
    }],
    input: inputOf({
      instanceId: z.string(),
      appSessionId: z.string(),
      tail: z.number().int().positive().max(AI_SESSION_TERMINAL_SNAPSHOT_MAX_TAIL_LINES).optional(),
    }),
    output: AiSessionTerminalSnapshotSchema,
    examples: ["thctl app-session terminal <instanceId> <appSessionId> --tail 200"],
    handler: appSessionTerminal,
  },
  {
    id: "app-session terminal-input", group: "app-session", name: "terminal-input", explicitYes: true, stage: "B", write: true,
    summary: `Send up to ${APP_TERMINAL_INPUT_MAX_BYTES} UTF-8 bytes to a running TTY with --yes; acceptance does not imply command completion`,
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    options: [
      { flags: "--text <text>", description: "Send literal text (choose one of --text, --stdin, --key)" },
      { flags: "--stdin", description: "Read UTF-8 input to EOF, including trailing newlines" },
      { flags: "--key <key>", description: "Repeatable: ctrl-a..ctrl-z, enter, tab, escape, backspace, delete, up, down, left, right, home, end, page-up, page-down, space", repeatable: true },
      { flags: "--enter", description: "Append a carriage return (also works alone)" },
    ],
    input: inputOf({
      instanceId: z.string(), appSessionId: z.string(), text: z.string().optional(), stdin: z.boolean().optional(),
      key: z.array(z.string()).optional(), enter: z.boolean().optional(),
    }),
    output: AppTerminalInputResultSchema,
    examples: [
      "thctl app-session terminal-input <instanceId> <appSessionId> --text 'git status' --enter --yes",
      "thctl app-session terminal-input <instanceId> <appSessionId> --key down --key enter --yes",
    ],
    handler: appSessionTerminalInput,
  },
  {
    id: "app-session screenshot", group: "app-session", name: "screenshot", stage: "B",
    summary: "Save a PNG screenshot of a GUI app session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appSessionId", description: "App session ID", required: true },
    ],
    options: [{ flags: "--out <file>", description: "Target file or directory (default <appSessionId>.png)" }],
    input: inputOf({ instanceId: z.string(), appSessionId: z.string(), out: z.string().optional() }),
    output: z.object({ path: z.string(), size: z.number(), contentType: z.string().optional() }),
    examples: ["thctl app-session screenshot <instanceId> <appSessionId> --out ./session.png"],
    handler: appSessionScreenshot,
  },
]);

const appProfileGroup = group("app-profile", "Manage browser profiles for instance apps", [
  {
    id: "app-profile list", group: "app-profile", name: "list", stage: "B",
    summary: "List browser profiles of an instance app",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appId: z.string() }),
    output: AppProfileListSchema,
    handler: appProfileList,
  },
  {
    id: "app-profile create", group: "app-profile", name: "create", stage: "B", write: true,
    summary: "Create a browser profile for an instance app",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
    ],
    options: [{ flags: "--name <name>", description: "Profile name" }],
    input: inputOf({ instanceId: z.string(), appId: z.string(), name: z.string() }),
    output: AppProfileSchema,
    handler: appProfileCreate,
  },
  {
    id: "app-profile rename", group: "app-profile", name: "rename", stage: "B", write: true,
    summary: "Rename a browser profile",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
      { name: "profileId", description: "Browser profile ID", required: true },
    ],
    options: [{ flags: "--name <name>", description: "New profile name" }],
    input: inputOf({ instanceId: z.string(), appId: z.string(), profileId: z.string(), name: z.string() }),
    output: AppProfileSchema,
    handler: appProfileRename,
  },
  {
    id: "app-profile set-default", group: "app-profile", name: "set-default", stage: "B", write: true,
    summary: "Set a browser profile as the app default",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
      { name: "profileId", description: "Browser profile ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appId: z.string(), profileId: z.string() }),
    output: AppProfileSchema,
    handler: appProfileSetDefault,
  },
  {
    id: "app-profile remove", group: "app-profile", name: "remove", stage: "B", write: true,
    summary: "Delete a browser profile and its browsing data",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "appId", description: "App ID", required: true },
      { name: "profileId", description: "Browser profile ID", required: true },
    ],
    input: inputOf({ instanceId: z.string(), appId: z.string(), profileId: z.string() }),
    output: z.object({ removed: z.boolean() }),
    handler: appProfileRemove,
  },
]);

const nodeGroup = group("node", "Inspect nodes", [
  {
    id: "node list", group: "node", name: "list", stage: "B",
    summary: "List nodes in the fleet directory",
    input: emptyInput,
    output: ControlPlaneNodeDirectorySchema,
    handler: nodeList,
  },
  {
    id: "node show", group: "node", name: "show", stage: "B",
    summary: "Show one node from the fleet directory",
    args: [{ name: "nodeId", description: "Node ID", required: true }],
    input: inputOf({ nodeId: z.string() }),
    output: ControlPlaneNodeDirectoryEntrySchema,
    handler: nodeShow,
  },
  {
    id: "node inspect", group: "node", name: "inspect", stage: "B",
    summary: "Inspect a node and its visible instances by node ID or exact name",
    args: [inspectTarget], input: inputOf({ target: z.string() }), output: nodeInspectSchema, handler: nodeInspect,
  },
  {
    id: "node rename", group: "node", name: "rename", stage: "B", write: true,
    summary: "Rename a node",
    args: [
      { name: "nodeId", description: "Node ID", required: true },
      { name: "name", description: "New display name", required: true },
    ],
    input: inputOf({ nodeId: z.string(), name: z.string() }),
    output: z.object({ id: z.string(), name: z.string() }),
    handler: nodeRename,
  },
  ...nodeExtraLeaves,
]);

const storyNodeOption = { flags: "--node <nodeId>", description: "Node that owns the story (resolved from the directory when omitted)" };
const storyAutomationArgs: CliArgument[] = [
  { name: "storyId", description: "Story ID", required: true },
  { name: "automationId", description: "Automation ID", required: true },
];
const storyAutomationInput = inputOf({ storyId: z.string(), automationId: z.string(), node: z.string().optional() });
const storyAutomationConfigOption = { flags: "--config <file>", description: "Story automation JSON file" };
const storyAutomationCreateInput = inputOf({ storyId: z.string(), node: z.string().optional(), config: z.string() });
const storyAutomationUpdateInput = inputOf({ storyId: z.string(), automationId: z.string(), node: z.string().optional(), config: z.string() });

const storyGroup = group("story", "Work with stories, documents and automations", [
  {
    id: "story list", group: "story", name: "list", stage: "B",
    summary: "List stories across visible nodes",
    input: emptyInput,
    output: z.object({ stories: z.array(StorySchema), unavailableNodeIds: z.array(z.string()) }),
    handler: storyList,
  },
  {
    id: "story show", group: "story", name: "show", stage: "B",
    summary: "Show one story",
    args: [{ name: "storyId", description: "Story ID", required: true }],
    options: [storyNodeOption],
    input: inputOf({ storyId: z.string(), node: z.string().optional() }),
    output: StorySchema,
    handler: storyShow,
  },
  {
    id: "story assistant status", group: "story", name: "assistant status", stage: "B",
    summary: "Show the local Node Agent default assistant",
    input: emptyInput,
    output: LocalAssistantStoryEntrySchema,
    handler: storyAssistantStatus,
  },
  {
    id: "story assistant update", group: "story", name: "assistant update", stage: "B", write: true,
    summary: "Update the local default assistant workspace",
    options: [
      { flags: "--instance <instanceId>", description: "Target instance on the local Node Agent" },
      { flags: "--folder <folderId>", description: "Target folder inside the instance" },
      { flags: "--revision <revision>", description: "Expected assistant revision (resolved from status when omitted)" },
    ],
    input: inputOf({ instance: z.string(), folder: z.string(), revision: z.string().optional() }),
    output: AssistantStorySnapshotSchema,
    handler: storyAssistantUpdate,
  },
  {
    id: "story assistant hide", group: "story", name: "assistant hide", stage: "B", write: true,
    summary: "Hide the local default assistant",
    options: [{ flags: "--revision <revision>", description: "Expected assistant revision (resolved from status when omitted)" }],
    input: inputOf({ revision: z.string().optional() }),
    output: AssistantStorySnapshotSchema,
    handler: storyAssistantHide,
  },
  {
    id: "story assistant show", group: "story", name: "assistant show", stage: "B", write: true,
    summary: "Show the hidden local default assistant",
    options: [{ flags: "--revision <revision>", description: "Expected assistant revision (resolved from status when omitted)" }],
    input: inputOf({ revision: z.string().optional() }),
    output: AssistantStorySnapshotSchema,
    handler: storyAssistantShow,
  },
  {
    id: "story create", group: "story", name: "create", stage: "B", write: true,
    summary: "Create a story",
    args: [{ name: "title", description: "Story title", required: true }],
    options: [
      storyNodeOption,
      { flags: "--description <description>", description: "Story description" },
      { flags: "--max-idle-ai-sessions <count>", description: "Idle AI session retention limit" },
    ],
    input: inputOf({ title: z.string(), node: z.string().optional(), description: z.string().optional(), maxIdleAiSessions: z.number().int().nonnegative().optional() }),
    output: StorySchema,
    handler: storyCreate,
  },
  {
    id: "story update", group: "story", name: "update", stage: "B", write: true,
    summary: "Update story metadata",
    args: [{ name: "storyId", description: "Story ID", required: true }],
    options: [
      storyNodeOption,
      { flags: "--title <title>", description: "New title" },
      { flags: "--description <description>", description: "New description" },
      { flags: "--max-idle-ai-sessions <count>", description: "Idle AI session retention limit" },
    ],
    input: inputOf({ storyId: z.string(), node: z.string().optional(), title: z.string().optional(), description: z.string().optional(), maxIdleAiSessions: z.number().int().nonnegative().optional() }),
    output: StorySchema,
    handler: storyUpdate,
  },
  {
    id: "story archive", group: "story", name: "archive", stage: "B", write: true,
    summary: "Archive a story",
    args: [{ name: "storyId", description: "Story ID", required: true }],
    options: [storyNodeOption],
    input: inputOf({ storyId: z.string(), node: z.string().optional() }),
    output: StorySchema,
    handler: storyArchive,
  },
  {
    id: "story restore", group: "story", name: "restore", stage: "B", write: true,
    summary: "Restore an archived story",
    args: [{ name: "storyId", description: "Story ID", required: true }],
    options: [storyNodeOption],
    input: inputOf({ storyId: z.string(), node: z.string().optional() }),
    output: StorySchema,
    handler: storyRestore,
  },
  {
    id: "story remove", group: "story", name: "remove", stage: "B", write: true,
    summary: "Remove a story",
    args: [{ name: "storyId", description: "Story ID", required: true }],
    options: [storyNodeOption],
    input: inputOf({ storyId: z.string(), node: z.string().optional() }),
    output: z.object({ deleted: z.boolean() }),
    handler: storyRemove,
  },
  {
    id: "story document update", group: "story", name: "document update", stage: "B", write: true,
    summary: "Update story document metadata",
    args: [
      { name: "storyId", description: "Story ID", required: true },
      { name: "path", description: "Document path inside the story", required: true },
    ],
    options: [
      storyNodeOption,
      { flags: "--title <title>", description: "New document title" },
      { flags: "--new-path <path>", description: "Move the document to this story path" },
    ],
    input: inputOf({ storyId: z.string(), path: z.string(), node: z.string().optional(), title: z.string().optional(), newPath: z.string().optional() }),
    output: StorySchema,
    handler: storyDocumentUpdate,
  },
  {
    id: "story document remove", group: "story", name: "document remove", stage: "B", write: true,
    summary: "Remove a story document",
    args: [
      { name: "storyId", description: "Story ID", required: true },
      { name: "path", description: "Document path inside the story", required: true },
    ],
    options: [storyNodeOption],
    input: inputOf({ storyId: z.string(), path: z.string(), node: z.string().optional() }),
    output: z.object({ deleted: z.boolean() }),
    handler: storyDocumentRemove,
  },
  {
    id: "story document reorder", group: "story", name: "document reorder", stage: "B", write: true,
    summary: "Reorder story documents",
    args: [
      { name: "storyId", description: "Story ID", required: true },
      { name: "path", description: "Document paths in the new order", required: true, variadic: true },
    ],
    options: [storyNodeOption],
    input: inputOf({ storyId: z.string(), path: z.array(z.string()), node: z.string().optional() }),
    output: StorySchema,
    handler: storyDocumentReorder,
  },
  {
    id: "story automation list", group: "story", name: "automation list", stage: "B",
    summary: "List story automations",
    args: [{ name: "storyId", description: "Story ID", required: true }],
    options: [storyNodeOption],
    input: inputOf({ storyId: z.string(), node: z.string().optional() }),
    output: StoryAutomationListSchema,
    handler: storyAutomationList,
  },
  {
    id: "story automation show", group: "story", name: "automation show", stage: "B",
    summary: "Show one story automation",
    args: storyAutomationArgs,
    options: [storyNodeOption],
    input: storyAutomationInput,
    output: StoryAutomationStatusSchema,
    handler: storyAutomationShow,
  },
  {
    id: "story automation create", group: "story", name: "automation create", stage: "B", write: true,
    summary: "Create a story automation from a JSON config file",
    args: [{ name: "storyId", description: "Story ID", required: true }],
    options: [storyNodeOption, storyAutomationConfigOption],
    input: storyAutomationCreateInput,
    output: StoryAutomationStatusSchema,
    handler: storyAutomationCreate,
  },
  {
    id: "story automation update", group: "story", name: "automation update", stage: "B", write: true,
    summary: "Update a story automation from a JSON config file",
    args: storyAutomationArgs,
    options: [storyNodeOption, storyAutomationConfigOption],
    input: storyAutomationUpdateInput,
    output: StoryAutomationStatusSchema,
    handler: storyAutomationUpdate,
  },
  {
    id: "story automation remove", group: "story", name: "automation remove", stage: "B", write: true,
    summary: "Remove a story automation",
    args: storyAutomationArgs,
    options: [storyNodeOption],
    input: storyAutomationInput,
    output: z.object({ deleted: z.boolean() }),
    handler: storyAutomationRemove,
  },
  {
    id: "story automation enable", group: "story", name: "automation enable", stage: "B", write: true,
    summary: "Enable a story automation",
    args: storyAutomationArgs,
    options: [storyNodeOption],
    input: storyAutomationInput,
    output: StoryAutomationStatusSchema,
    handler: storyAutomationEnable,
  },
  {
    id: "story automation disable", group: "story", name: "automation disable", stage: "B", write: true,
    summary: "Disable a story automation",
    args: storyAutomationArgs,
    options: [storyNodeOption],
    input: storyAutomationInput,
    output: StoryAutomationStatusSchema,
    handler: storyAutomationDisable,
  },
  {
    id: "story automation run", group: "story", name: "automation run", stage: "B", write: true,
    summary: "Run a story automation now",
    args: storyAutomationArgs,
    options: [
      storyNodeOption,
      { flags: "--request-id <id>", description: "Client request ID for retry-safe runs" },
    ],
    input: inputOf({ storyId: z.string(), automationId: z.string(), node: z.string().optional(), requestId: z.string().optional() }),
    output: StoryAutomationRunSchema,
    handler: storyAutomationRun,
  },
  {
    id: "story automation runs", group: "story", name: "automation runs", stage: "B",
    summary: "List recent automation runs",
    args: storyAutomationArgs,
    options: [storyNodeOption],
    input: storyAutomationInput,
    output: StoryAutomationRunsSchema,
    handler: storyAutomationRuns,
  },
]);

const triggerGroup = group("trigger", "Inspect and run instance triggers", [
  {
    id: "trigger list", group: "trigger", name: "list", stage: "B",
    summary: "List triggers from the control plane registry",
    options: [{ flags: "--instance <instanceId>", description: "Only triggers deployed to this instance" }],
    input: inputOf({ instance: z.string().optional() }),
    output: ControlPlaneTriggersSchema,
    handler: triggerList,
  },
  {
    id: "trigger show", group: "trigger", name: "show", stage: "B",
    summary: "Show one trigger and its deployments",
    args: [{ name: "configHash", description: "Trigger config hash", required: true }],
    options: [{ flags: "--instance <instanceId>", description: "Only deployments on this instance" }],
    input: inputOf({ configHash: z.string(), instance: z.string().optional() }),
    output: ControlPlaneTriggerSchema,
    handler: triggerShow,
  },
  {
    id: "trigger create", group: "trigger", name: "create", stage: "B", write: true,
    summary: "Create a trigger template and bind it to an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
    ],
    options: [{ flags: "--config <file>", description: "Trigger template JSON file" }],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), config: z.string() }),
    output: z.looseObject({ trigger: z.looseObject({ configHash: z.string() }), binding: z.unknown() }),
    handler: triggerCreate,
  },
  {
    id: "trigger update", group: "trigger", name: "update", stage: "B", write: true,
    summary: "Update a trigger template and fan out to its deployments",
    args: [{ name: "configHash", description: "Trigger config hash", required: true }],
    options: [{ flags: "--config <file>", description: "Trigger template JSON file" }],
    input: inputOf({ configHash: z.string(), config: z.string() }),
    output: z.looseObject({}),
    handler: triggerUpdate,
  },
  {
    id: "trigger remove", group: "trigger", name: "remove", stage: "B", write: true,
    summary: "Remove a trigger template and its deployments",
    args: [{ name: "configHash", description: "Trigger config hash", required: true }],
    input: inputOf({ configHash: z.string() }),
    output: z.looseObject({}),
    handler: triggerRemove,
  },
  {
    id: "trigger run", group: "trigger", name: "run", stage: "B", write: true,
    summary: "Run a trigger on an instance now",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "configHash", description: "Trigger config hash", required: true },
    ],
    options: [{ flags: "--deployment <deploymentId>", description: "Specific deployment to run" }],
    input: inputOf({ instanceId: z.string(), configHash: z.string(), deployment: z.string().optional() }),
    output: z.unknown(),
    handler: triggerRun,
  },
  {
    id: "trigger bind", group: "trigger", name: "bind", stage: "B", write: true,
    summary: "Bind a trigger template to an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "configHash", description: "Trigger config hash", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), configHash: z.string() }),
    output: z.object({ config: TriggerConfigSchema, deployment: TriggerDeploymentSchema, runtime: TriggerRuntimeStateSchema.optional() }),
    handler: triggerBind,
  },
  {
    id: "trigger unbind", group: "trigger", name: "unbind", stage: "B", write: true,
    summary: "Unbind a trigger template from an AI session",
    args: [
      { name: "instanceId", description: "Controlled instance ID", required: true },
      { name: "sessionId", description: "AI session ID", required: true },
      { name: "configHash", description: "Trigger config hash", required: true },
    ],
    input: inputOf({ instanceId: z.string(), sessionId: z.string(), configHash: z.string() }),
    output: z.unknown(),
    handler: triggerUnbind,
  },
  {
    id: "trigger apply", group: "trigger", name: "apply", stage: "B", write: true,
    summary: "Apply a trigger template to instances targeting an AI session",
    args: [{ name: "configHash", description: "Trigger config hash", required: true }],
    options: [
      { flags: "--instance <instanceId>", description: "Instance to deploy to (repeatable)", repeatable: true },
      { flags: "--session <sessionId>", description: "Target AI session ID" },
      { flags: "--disabled", description: "Create the deployment disabled" },
    ],
    input: inputOf({ configHash: z.string(), instance: z.array(z.string()).min(1), session: z.string(), disabled: z.boolean().optional() }),
    output: z.looseObject({ configHash: z.string(), results: z.array(z.unknown()) }),
    handler: triggerApply,
  },
]);

const modelGroup = group("model", "Inspect the model registry", [
  {
    id: "model list", group: "model", name: "list", stage: "B",
    summary: "List models in the public registry",
    input: emptyInput,
    output: PublicModelRegistrySchema,
    handler: modelList,
  },
  {
    id: "model show", group: "model", name: "show", stage: "B",
    summary: "Show one model",
    args: [{ name: "modelId", description: "Model entity ID", required: true }],
    input: inputOf({ modelId: z.string() }),
    output: PublicModelRegistryEntrySchema,
    handler: modelShow,
  },
  ...modelExtraLeaves,
]);

const userGroup = group("user", "Inspect users and their sessions", [
  {
    id: "user list", group: "user", name: "list", stage: "B",
    summary: "List Control Plane users",
    options: [{ flags: "--include-archived", description: "Include archived users" }],
    input: inputOf({ includeArchived: z.boolean().optional() }),
    output: z.array(ControlPlaneUserSummarySchema),
    handler: userList,
  },
  {
    id: "user show", group: "user", name: "show", stage: "B",
    summary: "Show one user",
    args: [{ name: "userId", description: "User ID", required: true }],
    input: inputOf({ userId: z.string() }),
    output: ControlPlaneUserDetailSchema,
    handler: userShow,
  },
  {
    id: "user sessions", group: "user", name: "sessions", stage: "B",
    summary: "List sessions of a user",
    args: [{ name: "userId", description: "User ID", required: true }],
    input: inputOf({ userId: z.string() }),
    output: z.array(ControlPlaneUserSessionSummarySchema),
    handler: userSessions,
  },
  {
    id: "user session-revoke", group: "user", name: "session-revoke", stage: "B", write: true,
    summary: "Revoke one session of a user",
    args: [
      { name: "userId", description: "User ID", required: true },
      { name: "sessionId", description: "Session ID", required: true },
    ],
    input: inputOf({ userId: z.string(), sessionId: z.string() }),
    output: z.object({ revoked: z.boolean() }),
    handler: userSessionRevoke,
  },
  ...userAccessLeaves,
]);

const skillScopeSchema = z.enum(["project", "user"]);
const skillTargetOptions = [
  { flags: "--scope <project|user>", description: "Skills scope: user (~/.agents/skills) or project (./.agents/skills), default user" },
  { flags: "--dir <path>", description: "Explicit skills root directory, overrides --scope" },
] as const;
const skillTargetInput = { scope: skillScopeSchema.optional(), dir: z.string().optional() };
const skillStatusRowSchema = z.looseObject({
  scope: z.string(),
  directory: z.string(),
  status: z.string(),
  version: z.string().optional(),
  latestVersion: z.string().optional(),
  managed: z.boolean().optional(),
  modified: z.boolean().nullable().optional(),
  command: z.string().optional(),
});
const skillChangeResultSchema = z.looseObject({
  name: z.string(),
  version: z.string(),
  from: z.string().optional(),
  scope: z.string().optional(),
  directory: z.string(),
  files: z.array(z.string()).optional(),
  verified: z.boolean().optional(),
  updated: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});

const skillGroup = group("skill", "Install and update the TaskHandoff Agent Skill", [
  {
    id: "skill status", group: "skill", name: "status", stage: "A",
    summary: "Show installed skill versions and the published release",
    options: [...skillTargetOptions],
    input: inputOf(skillTargetInput),
    output: z.array(skillStatusRowSchema),
    examples: ["thctl skill status", "thctl skill status --scope project --json"],
    handler: skillStatus,
  },
  {
    id: "skill install", group: "skill", name: "install", stage: "A", write: true,
    summary: "Install the TaskHandoff skill from the published index",
    options: [...skillTargetOptions],
    input: inputOf(skillTargetInput),
    output: skillChangeResultSchema,
    examples: ["thctl skill install", "thctl skill install --scope project --yes"],
    handler: skillInstall,
  },
  {
    id: "skill update", group: "skill", name: "update", stage: "A", write: true,
    summary: "Update the installed TaskHandoff skill to the published release",
    options: [
      ...skillTargetOptions,
      { flags: "--force", description: "Replace a locally modified installed copy" },
    ],
    input: inputOf({ ...skillTargetInput, force: z.boolean().optional() }),
    output: skillChangeResultSchema,
    examples: ["thctl skill update", "thctl skill update --force --yes"],
    handler: skillUpdate,
  },
]);

const eventsGroup = group("events", "Stream Control Plane events", [
  {
    id: "events", group: "events", name: "events", stage: "C",
    summary: "Subscribe to the Control Plane event stream as JSON Lines",
    options: [
      { flags: "--topic <topic>", description: "Event topic to subscribe to", repeatable: true },
      { flags: "--instance <instanceId>", description: "Only events of this instance" },
    ],
    input: inputOf({ topic: z.array(z.string()).optional(), instance: z.string().optional() }),
    output: EventWireEnvelopeSchema,
    outputMode: "json-lines",
    examples: ["thctl events", "thctl events --topic ai.sessions --instance <instanceId>", "thctl events --json"],
    handler: eventsCommand,
  },
], { flat: true });

const schemaGroup = group("schema", "Export the machine-readable CLI contract", [
  {
    id: "schema", group: "schema", name: "schema", stage: "A",
    summary: "Export the declared leaf command contracts as JSON Schema or Markdown",
    args: [
      { name: "group", description: "Command group" },
      { name: "leaf", description: "Leaf command name inside the group" },
    ],
    options: [
      { flags: "--format <json|md>", description: "Output format (default json)" },
      { flags: "--out <file>", description: "Write the export to a file" },
    ],
    input: inputOf({ group: z.string().optional(), leaf: z.string().optional(), format: z.enum(["json", "md"]).optional(), out: z.string().optional() }),
    output: looseOutput,
    examples: ["thctl schema --format json", "thctl schema instance stop", "thctl schema instance --format md --out instance.md"],
    handler: schemaCommand,
  },
], { flat: true });

export const CLI_GROUPS: readonly CliGroup[] = [
  profileGroup,
  sessionGroup,
  overviewGroup,
  instanceGroup,
  aiSessionGroup,
  appSessionGroup,
  appProfileGroup,
  nodeGroup,
  nodeJoinGroup,
  storyGroup,
  triggerGroup,
  modelGroup,
  ...settingsGroups,
  userGroup,
  skillGroup,
  eventsGroup,
  schemaGroup,
];

export const CLI_LEAVES: readonly CliLeaf[] = CLI_GROUPS.flatMap((entry) => entry.leaves);

export function findLeaf(id: string) {
  const normalized = id.trim().replace(/\s+/g, " ");
  return CLI_LEAVES.find((leaf) => leaf.id === normalized);
}

export function leavesForGroup(group: string) {
  return CLI_LEAVES.filter((leaf) => leaf.group === group);
}

export type { ControlPlaneClient };
