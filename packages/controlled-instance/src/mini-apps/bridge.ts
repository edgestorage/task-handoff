import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AiSessionCreateCoordinator, AiSessionRegistry } from "@task-handoff/ai-session-runtime";
import type { AiSessionStatus, AiSessionTimelineItem, AiSessionTurn } from "@task-handoff/protocol/ai-sessions";
import { createEntityId } from "@task-handoff/protocol/control-plane";
import {
  MINI_APP_BRIDGE_CAPABILITY,
  MINI_APP_BRIDGE_FILE_MAX_BYTES,
  MINI_APP_BRIDGE_SESSION_TTL_MS,
  MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES,
  MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS,
  MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS,
  MINI_APP_SCRIPT_RUN_RETENTION_MS,
  MiniAppBridgeAiSessionCreateInputSchema,
  MiniAppBridgeAiSessionCreateResultSchema,
  MiniAppBridgeAiSessionListResultSchema,
  MiniAppBridgeAiSessionReadResultSchema,
  MiniAppBridgeAiSessionTurnReadResultSchema,
  MiniAppBridgeFileReadInputSchema,
  MiniAppBridgeFileReadResultSchema,
  MiniAppBridgeSessionSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppBridgeBindingSchema,
  MiniAppBridgeScriptExecuteInputSchema,
  MiniAppBridgeScriptRunInputSchema,
  MiniAppScriptRunSchema,
  assertSafeMiniAppRelativePath,
  canonicalMiniAppJson,
  type MiniAppBridgeAiSessionCreateInput,
  type MiniAppBridgeAiSessionCreateResult,
  type MiniAppBridgeAiSessionListInput,
  type MiniAppBridgeAiSessionListResult,
  type MiniAppBridgeAiSessionReadInput,
  type MiniAppBridgeAiSessionReadResult,
  type MiniAppBridgeAiSessionTurnReadInput,
  type MiniAppBridgeAiSessionTurnReadResult,
  type MiniAppBridgeBinding,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeFileReadInput,
  type MiniAppBridgeFileReadResult,
  type MiniAppBridgeSession,
  type MiniAppBridgeSessionCreateInput,
  type MiniAppBridgeScriptExecuteInput,
  type MiniAppBridgeScriptRunInput,
  type MiniAppInstanceScript,
  type MiniAppScriptRun,
  type MiniAppFrontendManifest,
} from "@task-handoff/protocol/mini-app-internal";
import { z } from "zod";
import type { MiniAppPackageStore } from "./package-store";
import type { MiniAppScriptRunner } from "./script-executor";

const MiniAppBridgeStartInputSchema = MiniAppBridgeBindingSchema;

export type MiniAppBridgeStartInput = z.infer<typeof MiniAppBridgeStartInputSchema>;

type MiniAppBridgeErrorOptions = {
  statusCode?: number;
  path?: string;
};

export class MiniAppBridgeError extends Error {
  readonly code: MiniAppBridgeErrorCode;
  readonly statusCode: number;
  readonly path?: string;

  constructor(code: MiniAppBridgeErrorCode, message: string, options: MiniAppBridgeErrorOptions = {}) {
    super(message);
    this.name = "MiniAppBridgeError";
    this.code = code;
    this.statusCode = options.statusCode ?? defaultBridgeStatus(code);
    if (options.path !== undefined) this.path = options.path;
  }
}

type MiniAppBridgeControllerOptions = {
  instanceId: string;
  store: MiniAppPackageStore;
  workspaceRoot?: string;
  aiSessions?: Pick<AiSessionRegistry, "get" | "list">;
  aiSessionCreate?: Pick<AiSessionCreateCoordinator, "create">;
  aiSessionTimeline?: { turnTimeline(sessionId: string, turnId: string): Promise<{ items: AiSessionTimelineItem[] }> };
  scriptExecution?: MiniAppScriptRunner;
  now?: () => Date;
  ttlMs?: number;
};

type StoredBridgeSession = MiniAppBridgeSession & {
  actorRef: string;
  workspaceRoot: string;
  declaredScriptIds: Set<string>;
};

type StoredScriptRun = {
  actorRef: string;
  fingerprint: string;
  record: MiniAppScriptRun;
  controller: AbortController;
  completion: Promise<void>;
};

function defaultBridgeStatus(code: MiniAppBridgeErrorCode) {
  if (code === "bridge_session_not_found" || code === "bridge_ai_session_not_found" || code === "bridge_file_not_found" || code === "bridge_script_not_found" || code === "bridge_script_run_not_found") return 404;
  if (code === "bridge_session_expired" || code === "bridge_capability_denied" || code === "bridge_path_forbidden" || code === "bridge_ai_session_forbidden") return 403;
  if (code === "bridge_revision_mismatch" || code === "bridge_session_conflict" || code === "bridge_package_mismatch" || code === "bridge_workspace_unavailable" || code === "bridge_script_busy" || code === "bridge_script_run_conflict" || code === "bridge_script_unavailable") return 409;
  if (code === "bridge_file_too_large") return 413;
  if (code === "bridge_ai_session_create_failed" || code === "bridge_script_input_invalid") return 400;
  return 400;
}

function bridgeError(code: MiniAppBridgeErrorCode, message: string, options: MiniAppBridgeErrorOptions = {}) {
  return new MiniAppBridgeError(code, message, options);
}

function digestOfBytes(value: Buffer) {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function withinRoot(candidate: string, root: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function canonicalWorkspaceRoot(input: string | undefined) {
  if (!input?.trim()) return undefined;
  let root: string;
  try {
    root = fs.realpathSync(input);
  } catch {
    return undefined;
  }
  return fs.statSync(root, { throwIfNoEntry: false })?.isDirectory() ? root : undefined;
}

function pagination(totalItems: number, page: number, pageSize: number) {
  return {
    page,
    pageSize,
    totalItems,
    totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize),
    hasMore: page * pageSize < totalItems,
  };
}

function sessionSummary(session: AiSessionStatus) {
  return {
    id: session.id,
    agent: session.agent,
    ...(session.title ? { title: session.title } : {}),
    status: session.status,
    ...(session.storyId ? { storyId: session.storyId } : {}),
    updatedAt: session.updatedAt,
  };
}

function turnSummary(turn: AiSessionTurn) {
  const startedAt = turn.startedAt || turn.updatedAt || turn.completedAt;
  if (!startedAt) return undefined;
  return {
    id: turn.id,
    status: turn.status,
    phase: turn.phase || "unknown",
    startedAt,
    updatedAt: turn.updatedAt || startedAt,
    ...(turn.completedAt ? { completedAt: turn.completedAt } : {}),
  };
}

function projectTimelineItems(sessionId: string, turnId: string, items: AiSessionTimelineItem[], maxTextChars: number): MiniAppBridgeAiSessionTurnReadResult["items"] {
  const projected: MiniAppBridgeAiSessionTurnReadResult["items"] = [];
  for (const item of items) {
    const text = (value: string | undefined) => value === undefined ? undefined : Array.from(value).slice(0, maxTextChars).join("");
    if (item.type === "user-message") {
      projected.push({ id: `${sessionId}:${turnId}:${item.id}`, type: "user-message", text: text(item.text) || "" });
      continue;
    }
    if (item.type === "ai-message") {
      projected.push({ id: `${sessionId}:${turnId}:${item.id}`, type: "ai-message", text: text(item.text) || "" });
      continue;
    }
    projected.push({
      id: `${sessionId}:${turnId}:${item.id}`,
      type: "activity",
      activityKind: item.activityKind,
      title: item.title,
      ...(item.status ? { status: item.status } : {}),
      ...(text(item.summary) !== undefined ? { summary: text(item.summary) } : {}),
      ...(text(item.input) !== undefined ? { input: text(item.input) } : {}),
      ...(text(item.output) !== undefined ? { output: text(item.output) } : {}),
    });
  }
  return projected;
}

export class MiniAppBridgeController {
  private readonly instanceId: string;
  private readonly store: MiniAppPackageStore;
  private readonly workspaceRoot?: string;
  private readonly aiSessions?: Pick<AiSessionRegistry, "get" | "list">;
  private readonly aiSessionCreate?: Pick<AiSessionCreateCoordinator, "create">;
  private readonly aiSessionTimeline?: MiniAppBridgeControllerOptions["aiSessionTimeline"];
  private readonly scriptExecution?: MiniAppScriptRunner;
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly sessions = new Map<string, StoredBridgeSession>();
  private readonly scriptRuns = new Map<string, StoredScriptRun>();
  private readonly scriptIdempotency = new Map<string, string>();

  constructor(options: MiniAppBridgeControllerOptions) {
    this.instanceId = options.instanceId;
    this.store = options.store;
    this.workspaceRoot = canonicalWorkspaceRoot(options.workspaceRoot);
    this.aiSessions = options.aiSessions;
    this.aiSessionCreate = options.aiSessionCreate;
    this.aiSessionTimeline = options.aiSessionTimeline;
    this.scriptExecution = options.scriptExecution;
    this.now = options.now || (() => new Date());
    this.ttlMs = options.ttlMs || MINI_APP_BRIDGE_SESSION_TTL_MS;
  }

  start(rawInput: unknown): MiniAppBridgeSession {
    const input = MiniAppBridgeStartInputSchema.parse(rawInput);
    this.prune();
    const previous = this.sessions.get(input.sessionId);
    if (previous) {
      if (
        previous.actorRef === input.actorRef
        && previous.appId === input.appId
        && previous.viewId === input.viewId
        && previous.revision === input.revision
        && previous.frontendDigest === input.frontendDigest
        && previous.instanceDigest === input.instanceDigest
        && previous.storyId === input.storyId
      ) {
        return this.publicSession(previous);
      }
      throw bridgeError("bridge_session_conflict", "Bridge session ID is already bound to another view.");
    }
    if (!this.workspaceRoot) {
      throw bridgeError("bridge_workspace_unavailable", "The instance has no authorized primary workspace.");
    }
    const frontend = this.store.readFrontendManifest(input.frontendDigest);
    if (input.instanceDigest) this.store.readInstanceManifest(input.instanceDigest);
    const declaredScriptIds = new Set((frontend.scripts || []).map((script) => script.id));
    const capabilities = bridgeCapabilities(frontend, {
      fileRead: Boolean(this.workspaceRoot),
      aiSessionRead: Boolean(this.aiSessions),
      aiSessionCreate: Boolean(this.aiSessionCreate && this.workspaceRoot),
      scriptExecute: Boolean(this.scriptExecution?.available && input.instanceDigest),
    });
    const now = this.now();
    const session = MiniAppBridgeSessionSchema.parse({
      id: input.sessionId,
      instanceId: this.instanceId,
      appId: input.appId,
      viewId: input.viewId,
      revision: input.revision,
      frontendDigest: input.frontendDigest,
      ...(input.instanceDigest ? { instanceDigest: input.instanceDigest } : {}),
      ...(input.storyId ? { storyId: input.storyId } : {}),
      capabilities,
      workspaceId: "primary",
      expiresAt: new Date(now.getTime() + this.ttlMs).toISOString(),
    });
    this.sessions.set(session.id, {
      ...session,
      actorRef: input.actorRef,
      workspaceRoot: this.workspaceRoot,
      declaredScriptIds,
    });
    return session;
  }

  close(binding: MiniAppBridgeBinding) {
    this.prune();
    const parsed = MiniAppBridgeBindingSchema.parse(binding);
    const session = this.sessions.get(parsed.sessionId);
    if (!session) return false;
    this.assertSameBinding(session, parsed);
    return this.sessions.delete(parsed.sessionId);
  }

  readFile(binding: MiniAppBridgeBinding, input: MiniAppBridgeFileReadInput): MiniAppBridgeFileReadResult {
    const parsed = MiniAppBridgeFileReadInputSchema.parse(input);
    const session = this.requireSession(binding, "fileRead");
    try {
      assertSafeMiniAppRelativePath(parsed.path, "file path");
    } catch {
      throw bridgeError("bridge_path_forbidden", "Workspace path must stay inside the authorized root.", { path: parsed.path });
    }
    const candidate = path.join(session.workspaceRoot, ...parsed.path.split("/"));
    let canonical: string;
    try {
      canonical = fs.realpathSync(candidate);
    } catch {
      throw bridgeError("bridge_file_not_found", "Workspace file was not found.", { path: parsed.path });
    }
    if (!withinRoot(canonical, session.workspaceRoot)) {
      throw bridgeError("bridge_path_forbidden", "Workspace file escapes the authorized root.", { path: parsed.path });
    }
    const sourceStat = fs.lstatSync(candidate);
    if (sourceStat.isSymbolicLink()) {
      throw bridgeError("bridge_path_forbidden", "Workspace file must not be a symbolic link.", { path: parsed.path });
    }
    const stat = fs.statSync(canonical);
    if (!stat.isFile()) {
      throw bridgeError("bridge_file_not_regular", "Workspace path is not a regular file.", { path: parsed.path });
    }
    if (stat.size > MINI_APP_BRIDGE_FILE_MAX_BYTES) {
      throw bridgeError("bridge_file_too_large", `Workspace file exceeds ${MINI_APP_BRIDGE_FILE_MAX_BYTES} bytes.`, { path: parsed.path });
    }
    const bytes = fs.readFileSync(canonical);
    if (bytes.length !== stat.size) {
      throw bridgeError("bridge_file_not_regular", "Workspace file changed while it was read.", { path: parsed.path });
    }
    let content: string;
    if (parsed.encoding === "utf8") {
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw bridgeError("bridge_file_not_utf8", "Workspace file is not valid UTF-8.", { path: parsed.path });
      }
    } else {
      content = bytes.toString("base64");
    }
    return MiniAppBridgeFileReadResultSchema.parse({
      path: parsed.path,
      encoding: parsed.encoding,
      content,
      sizeBytes: bytes.length,
      digest: digestOfBytes(bytes),
    });
  }

  listAiSessions(binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionListInput): MiniAppBridgeAiSessionListResult {
    const session = this.requireSession(binding, "aiSessionRead");
    const candidates = this.authorizedAiSessions(session).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
    const offset = (input.page - 1) * input.pageSize;
    return MiniAppBridgeAiSessionListResultSchema.parse({
      sessions: candidates.slice(offset, offset + input.pageSize).map(sessionSummary),
      pagination: pagination(candidates.length, input.page, input.pageSize),
    });
  }

  readAiSession(binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionReadInput): MiniAppBridgeAiSessionReadResult {
    const session = this.requireSession(binding, "aiSessionRead");
    const target = this.requireAiSession(session, input.sessionId);
    const turns = (target.turns || []).map(turnSummary).filter((turn) => turn !== undefined).slice(0, 50);
    let canonicalCwd: string | undefined;
    if (target.cwd) {
      try { canonicalCwd = fs.realpathSync(target.cwd); } catch { canonicalCwd = undefined; }
    }
    const cwd = canonicalCwd && withinRoot(canonicalCwd, session.workspaceRoot)
      ? path.relative(session.workspaceRoot, canonicalCwd).split(path.sep).join("/") || "."
      : undefined;
    return MiniAppBridgeAiSessionReadResultSchema.parse({
      session: sessionSummary(target),
      ...(cwd ? { cwd } : {}),
      ...(target.modelSelection?.modelName ? { modelName: target.modelSelection.modelName } : {}),
      ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
      turns,
    });
  }

  async readAiSessionTurn(binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionTurnReadInput): Promise<MiniAppBridgeAiSessionTurnReadResult> {
    const session = this.requireSession(binding, "aiSessionRead");
    const target = this.requireAiSession(session, input.sessionId);
    const turn = (target.turns || []).find((candidate) => candidate.id === input.turnId || candidate.providerTurnId === input.turnId);
    if (!turn) throw bridgeError("bridge_ai_session_not_found", "AI Session turn was not found.", { path: input.turnId });
    if (!this.aiSessionTimeline) throw bridgeError("bridge_capability_denied", "AI Session timeline reads are not available.");
    const timeline = await this.aiSessionTimeline.turnTimeline(target.id, turn.id).catch((error: unknown) => {
      throw bridgeError("bridge_capability_denied", error instanceof Error ? error.message : String(error));
    });
    const offset = (input.page - 1) * input.pageSize;
    return MiniAppBridgeAiSessionTurnReadResultSchema.parse({
      sessionId: target.id,
      turnId: turn.id,
      items: projectTimelineItems(target.id, turn.id, timeline.items.slice(offset, offset + input.pageSize), input.maxTextChars),
      pagination: pagination(timeline.items.length, input.page, input.pageSize),
    });
  }

  async createAiSession(binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionCreateInput): Promise<MiniAppBridgeAiSessionCreateResult> {
    const parsed = MiniAppBridgeAiSessionCreateInputSchema.parse(input);
    const session = this.requireSession(binding, "aiSessionCreate");
    const coordinator = this.aiSessionCreate;
    if (!coordinator) throw bridgeError("bridge_capability_denied", "AI Session creation is not available.");
    const result = await coordinator.create({
      agent: parsed.agent,
      cwd: session.workspaceRoot,
      ...(session.storyId ? { storyId: session.storyId } : {}),
      message: parsed.message,
      permissionMode: parsed.permissionMode,
      clientRequestId: parsed.clientRequestId,
      ...(parsed.modelSelection ? { modelSelection: parsed.modelSelection } : {}),
      ...(parsed.reasoningEffort ? { reasoningEffort: parsed.reasoningEffort } : {}),
      attachments: [],
      references: [],
    }).catch((error: unknown) => {
      throw bridgeError(
        "bridge_ai_session_create_failed",
        error instanceof Error ? error.message : String(error),
      );
    });
    return MiniAppBridgeAiSessionCreateResultSchema.parse({
      disposition: result.disposition === "already-created" ? "already-created" : "created",
      aiSessionId: result.aiSessionId,
    });
  }

  async executeScript(binding: MiniAppBridgeBinding, rawInput: MiniAppBridgeScriptExecuteInput): Promise<MiniAppScriptRun> {
    const input = MiniAppBridgeScriptExecuteInputSchema.parse(rawInput);
    const session = this.requireSession(binding, "scriptExecute");
    const executor = this.scriptExecution;
    if (!executor?.available || !session.instanceDigest) {
      throw bridgeError("bridge_script_unavailable", "Script execution isolation is not available on this instance.");
    }
    if (!session.declaredScriptIds.has(input.scriptId)) {
      throw bridgeError("bridge_script_not_found", `The frontend does not declare script ${input.scriptId}.`, { path: input.scriptId });
    }
    let resolved: ReturnType<MiniAppPackageStore["readInstanceScript"]>;
    try {
      resolved = this.store.readInstanceScript(session.instanceDigest, input.scriptId);
    } catch {
      throw bridgeError("bridge_script_not_found", `Instance package does not expose script ${input.scriptId}.`, { path: input.scriptId });
    }
    const parsedInput = this.scriptInput(resolved.script, input.input);
    const key = canonicalMiniAppJson({
      actorRef: session.actorRef,
      appId: session.appId,
      revision: session.revision,
      instanceDigest: session.instanceDigest,
      clientRequestId: input.clientRequestId,
    });
    const fingerprint = canonicalMiniAppJson({
      scriptId: input.scriptId,
      input: parsedInput,
    });
    const existingId = this.scriptIdempotency.get(key);
    if (existingId) {
      const existing = this.scriptRuns.get(existingId);
      if (!existing || existing.fingerprint !== fingerprint) {
        throw bridgeError("bridge_script_run_conflict", "The request identity was already used for a different script invocation.");
      }
      return this.publicScriptRun(existing);
    }
    const active = [...this.scriptRuns.values()].filter((run) => run.record.status === "running");
    if (active.length >= MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS) {
      throw bridgeError("bridge_script_busy", "The instance reached its concurrent script execution limit.");
    }
    if (active.some((run) => (
      run.record.appId === session.appId
      && run.record.revision === session.revision
      && run.record.instanceDigest === session.instanceDigest
    ))) {
      throw bridgeError("bridge_script_busy", "This App already has a script running.");
    }

    const runId = createEntityId("mini_app_run");
    const record = MiniAppScriptRunSchema.parse({
      runId,
      clientRequestId: input.clientRequestId,
      appId: session.appId,
      revision: session.revision,
      frontendDigest: session.frontendDigest,
      instanceDigest: session.instanceDigest,
      scriptId: input.scriptId,
      status: "running",
      startedAt: this.now().toISOString(),
      stdout: "",
      stderr: "",
      outputBytes: 0,
      outputTruncated: false,
    });
    const run: StoredScriptRun = {
      actorRef: session.actorRef,
      fingerprint,
      record,
      controller: new AbortController(),
      completion: Promise.resolve(),
    };
    this.scriptRuns.set(runId, run);
    this.scriptIdempotency.set(key, runId);
    run.completion = this.runScript(run, executor, resolved.script, parsedInput, resolved.entryPath, resolved.artifact.root)
      .catch((error: unknown) => this.failScriptRun(run, error));
    return this.publicScriptRun(run);
  }

  async readScriptRun(binding: MiniAppBridgeBinding, rawInput: MiniAppBridgeScriptRunInput): Promise<MiniAppScriptRun> {
    const input = MiniAppBridgeScriptRunInputSchema.parse(rawInput);
    const session = this.requireSession(binding, "scriptExecute");
    const run = this.scriptRuns.get(input.runId);
    if (!run) {
      throw bridgeError("bridge_script_run_not_found", "Script run was not found.");
    }
    this.assertRunScope(run, session);
    return this.publicScriptRun(run);
  }

  async cancelScriptRun(binding: MiniAppBridgeBinding, rawInput: MiniAppBridgeScriptRunInput): Promise<MiniAppScriptRun> {
    const input = MiniAppBridgeScriptRunInputSchema.parse(rawInput);
    const session = this.requireSession(binding, "scriptExecute");
    const run = this.scriptRuns.get(input.runId);
    if (!run) {
      throw bridgeError("bridge_script_run_not_found", "Script run was not found.");
    }
    this.assertRunScope(run, session);
    if (run.record.status === "running") run.controller.abort();
    await run.completion;
    return this.publicScriptRun(run);
  }

  private scriptInput(script: MiniAppInstanceScript, input: unknown) {
    if (!script.inputSchema) return input;
    try {
      const parsed = z.fromJSONSchema(script.inputSchema).safeParse(input);
      if (!parsed.success) {
        throw new Error(parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
      }
      return parsed.data;
    } catch (error) {
      throw bridgeError("bridge_script_input_invalid", error instanceof Error ? error.message : String(error), { path: "$" });
    }
  }

  private async runScript(
    run: StoredScriptRun,
    executor: MiniAppScriptRunner,
    script: MiniAppInstanceScript,
    input: unknown,
    entryPath: string,
    packageRoot: string,
  ) {
    let result: Awaited<ReturnType<MiniAppScriptRunner["run"]>>;
    try {
      result = await executor.run({
        entryPath,
        packageRoot,
        input,
        timeoutMs: script.timeoutMs ?? MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS,
        maxOutputBytes: script.maxOutputBytes ?? MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES,
        signal: run.controller.signal,
      });
    } catch (error) {
      result = {
        status: "failed",
        error: { code: "script_failed", message: error instanceof Error ? error.message : String(error) },
        stdout: "",
        stderr: "",
        outputBytes: 0,
        outputTruncated: false,
      };
    }
    let output = result.output;
    let status = result.status;
    let error = result.error;
    if (status === "succeeded" && script.outputSchema) {
      try {
        const parsed = z.fromJSONSchema(script.outputSchema).safeParse(output);
        if (!parsed.success) {
          status = "failed";
          output = undefined;
          error = {
            code: "script_output_invalid",
            message: parsed.error.issues.map((issue) => `${issue.path.join(".") || "output"}: ${issue.message}`).join("; "),
          };
        } else {
          output = parsed.data;
        }
      } catch (cause) {
        status = "failed";
        output = undefined;
        error = { code: "script_output_invalid", message: cause instanceof Error ? cause.message : String(cause) };
      }
    }
    run.record = MiniAppScriptRunSchema.parse({
      ...run.record,
      status,
      completedAt: this.now().toISOString(),
      ...(output !== undefined ? { output } : {}),
      ...(error ? { error } : {}),
      stdout: result.stdout,
      stderr: result.stderr,
      outputBytes: result.outputBytes,
      outputTruncated: result.outputTruncated,
    });
  }

  private publicScriptRun(run: StoredScriptRun) {
    return MiniAppScriptRunSchema.parse(run.record);
  }

  private failScriptRun(run: StoredScriptRun, error: unknown) {
    run.record = MiniAppScriptRunSchema.parse({
      ...run.record,
      status: "failed",
      completedAt: this.now().toISOString(),
      error: {
        code: "script_failed",
        message: error instanceof Error ? error.message : String(error),
      },
    });
  }

  private assertRunScope(run: StoredScriptRun, session: StoredBridgeSession) {
    if (
      run.actorRef !== session.actorRef
      || run.record.appId !== session.appId
      || run.record.revision !== session.revision
      || run.record.frontendDigest !== session.frontendDigest
      || run.record.instanceDigest !== session.instanceDigest
    ) {
      throw bridgeError("bridge_script_run_not_found", "Script run was not found.");
    }
  }

  private publicSession(session: StoredBridgeSession): MiniAppBridgeSession {
    const { actorRef: _actorRef, workspaceRoot: _workspaceRoot, declaredScriptIds: _declaredScriptIds, ...publicSession } = session;
    return MiniAppBridgeSessionSchema.parse(publicSession);
  }

  private requireSession(binding: MiniAppBridgeBinding, capability: keyof MiniAppBridgeSession["capabilities"]): StoredBridgeSession {
    this.prune();
    const parsed = MiniAppBridgeBindingSchema.parse(binding);
    const session = this.sessions.get(parsed.sessionId);
    if (!session) throw bridgeError("bridge_session_not_found", "Bridge session was not found.");
    this.assertSameBinding(session, parsed);
    if (!session.capabilities[capability]) throw bridgeError("bridge_capability_denied", `Bridge capability ${capability} is not granted.`);
    return session;
  }

  private assertSameBinding(session: StoredBridgeSession, binding: MiniAppBridgeBinding) {
    if (session.actorRef !== binding.actorRef) {
      throw bridgeError("bridge_capability_denied", "Bridge session belongs to another operator.");
    }
    if (
      session.viewId !== binding.viewId
      || session.appId !== binding.appId
      || session.revision !== binding.revision
      || session.frontendDigest !== binding.frontendDigest
      || session.instanceDigest !== binding.instanceDigest
      || session.storyId !== binding.storyId
    ) {
      throw bridgeError("bridge_revision_mismatch", "Bridge request does not match the bound App revision.");
    }
  }

  private authorizedAiSessions(session: StoredBridgeSession) {
    const sessions = this.aiSessions?.list() || [];
    return sessions.filter((candidate) => {
      if (candidate.lineage?.kind === "subagent") return false;
      if (session.storyId) return candidate.storyId === session.storyId;
      return true;
    });
  }

  private requireAiSession(session: StoredBridgeSession, sessionId: string) {
    const target = this.aiSessions?.get(sessionId);
    if (!target) throw bridgeError("bridge_ai_session_not_found", "AI Session was not found.");
    if (session.storyId && target.storyId !== session.storyId) {
      throw bridgeError("bridge_ai_session_forbidden", "AI Session is not part of this App's Story.");
    }
    if (target.lineage?.kind === "subagent") {
      throw bridgeError("bridge_ai_session_forbidden", "Sub-agent sessions are not exposed through the Bridge.");
    }
    return target;
  }

  private prune() {
    const now = this.now().getTime();
    for (const [id, session] of this.sessions) {
      if (Date.parse(session.expiresAt) <= now) {
        this.sessions.delete(id);
      }
    }
    for (const [runId, run] of this.scriptRuns) {
      const completedAt = run.record.completedAt ? Date.parse(run.record.completedAt) : undefined;
      if (completedAt !== undefined && now - completedAt > MINI_APP_SCRIPT_RUN_RETENTION_MS) {
        this.scriptRuns.delete(runId);
      }
    }
    for (const [key, runId] of this.scriptIdempotency) {
      if (!this.scriptRuns.has(runId)) this.scriptIdempotency.delete(key);
    }
  }
}

function bridgeCapabilities(
  frontend: MiniAppFrontendManifest,
  supported: MiniAppBridgeSession["capabilities"],
): MiniAppBridgeSession["capabilities"] {
  const declared = new Set(frontend.capabilities || []);
  return {
    fileRead: supported.fileRead && declared.has(MINI_APP_BRIDGE_CAPABILITY.FileRead),
    aiSessionRead: supported.aiSessionRead && declared.has(MINI_APP_BRIDGE_CAPABILITY.AiSessionRead),
    aiSessionCreate: supported.aiSessionCreate && declared.has(MINI_APP_BRIDGE_CAPABILITY.AiSessionCreate),
    scriptExecute: supported.scriptExecute && declared.has(MINI_APP_BRIDGE_CAPABILITY.ScriptExecute),
  };
}
