import fs from "node:fs";
import {
  InstancePrivateModelCatalogSchema,
  modelNameEntryIdentity,
  parseInstancePrivateModelCatalog,
  type InstancePrivateModelCatalog,
} from "@task-handoff/core/core/instance-private-model-catalog";
import {
  AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT,
  AiSessionEntityModelSelectionSchema,
  AiSessionNextInputSuggestionReasoningEffortSchema,
  isAiSessionBuiltinModelSelection,
  isAiSessionEntityModelSelection,
  isAiSessionModelSelectionAllowedForAgent,
  type AiSessionBuiltinModelSelection,
  type AiSessionEntityModelSelection,
  type AiSessionModelSelection,
  type AiSessionNextInputSuggestionReasoningEffort,
} from "@task-handoff/protocol/ai-sessions";
import { parseCodexInstanceSettings } from "@task-handoff/protocol/control-plane";
import { acpAgentProtocols } from "@task-handoff/ai-session-runtime/acp-model";

export const ControlledPrivateModelCatalogSchema = InstancePrivateModelCatalogSchema;
export type ControlledPrivateModelCatalog = InstancePrivateModelCatalog;

export type ControlledPrivateModelCatalogSource = "environment" | "private-config-file" | "none";

function privateConfigFilePath(env: NodeJS.ProcessEnv) {
  return env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH?.trim() || "";
}

export function readControlledPrivateModelCatalog(env: NodeJS.ProcessEnv = process.env) {
  return readControlledPrivateModelCatalogSource(env).catalog;
}

export function readControlledPrivateModelCatalogSource(env: NodeJS.ProcessEnv = process.env): {
  catalog: ControlledPrivateModelCatalog | undefined;
  source: ControlledPrivateModelCatalogSource;
} {
  const serializedCatalog = env.TASK_HANDOFF_PRIVATE_MODEL_CATALOG_JSON;
  if (serializedCatalog !== undefined) {
    return { catalog: parseControlledPrivateModelCatalog(JSON.parse(serializedCatalog), env), source: "environment" };
  }
  // The Docker entrypoint reads the root-only config before dropping privileges.
  // An absent environment value therefore authoritatively means no catalog.
  if (env.TASK_HANDOFF_PRIVATE_CONFIG_LOADED === "1") return { catalog: undefined, source: "none" };

  const filePath = privateConfigFilePath(env);
  if (!filePath || !fs.existsSync(filePath)) return { catalog: undefined, source: "none" };
  const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  if (root.modelCatalog === undefined) return { catalog: undefined, source: "none" };
  return { catalog: parseControlledPrivateModelCatalog(root.modelCatalog, env), source: "private-config-file" };
}

export function readControlledPrivateCodexSettings(env: NodeJS.ProcessEnv = process.env) {
  const serializedSettings = env.TASK_HANDOFF_PRIVATE_CODEX_SETTINGS_JSON;
  if (serializedSettings !== undefined) return parseCodexInstanceSettings(JSON.parse(serializedSettings));
  if (env.TASK_HANDOFF_PRIVATE_CONFIG_LOADED === "1") return undefined;
  const filePath = privateConfigFilePath(env);
  if (!filePath || !fs.existsSync(filePath)) return undefined;
  const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  return root.codexSettings === undefined ? undefined : parseCodexInstanceSettings(root.codexSettings);
}

export function readControlledPrivateOpenCodeBriefToolUpdates(env: NodeJS.ProcessEnv = process.env) {
  const projected = env.TASK_HANDOFF_PRIVATE_OPENCODE_BRIEF_TOOL_UPDATES;
  if (projected !== undefined) return projected !== "0";
  if (env.TASK_HANDOFF_PRIVATE_CONFIG_LOADED === "1") return true;
  const filePath = privateConfigFilePath(env);
  if (!filePath || !fs.existsSync(filePath)) return true;
  const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  return root.openCodeBriefToolUpdates !== false;
}

export function readControlledPrivateCodexBuiltinProviderEnabled(env: NodeJS.ProcessEnv = process.env) {
  const projected = env.TASK_HANDOFF_PRIVATE_CODEX_BUILTIN_PROVIDER_ENABLED;
  if (projected !== undefined) {
    const normalized = projected.trim().toLowerCase();
    return normalized === "1" || normalized === "true";
  }
  if (env.TASK_HANDOFF_PRIVATE_CONFIG_LOADED === "1") return false;
  const filePath = privateConfigFilePath(env);
  if (!filePath || !fs.existsSync(filePath)) return false;
  const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  return root.codexBuiltinProviderEnabled === true;
}

export function readControlledPrivateAiSessionNextInputSuggestionEnabled(env: NodeJS.ProcessEnv = process.env) {
  const projected = env.TASK_HANDOFF_PRIVATE_AI_SESSION_NEXT_INPUT_SUGGESTION_ENABLED;
  if (projected !== undefined) {
    const normalized = projected.trim().toLowerCase();
    return normalized === "1" || normalized === "true";
  }
  if (env.TASK_HANDOFF_PRIVATE_CONFIG_LOADED === "1") return false;
  const filePath = privateConfigFilePath(env);
  if (!filePath || !fs.existsSync(filePath)) return false;
  const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  return root.aiSessionNextInputSuggestionEnabled === true;
}

export function readControlledPrivateAiSessionNextInputSuggestionReasoningEffort(
  env: NodeJS.ProcessEnv = process.env,
): AiSessionNextInputSuggestionReasoningEffort {
  const parse = (value: unknown) => AiSessionNextInputSuggestionReasoningEffortSchema.safeParse(value).data
    ?? AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT;
  const projected = env.TASK_HANDOFF_PRIVATE_AI_SESSION_NEXT_INPUT_SUGGESTION_REASONING_EFFORT;
  if (projected !== undefined) return parse(projected.trim().toLowerCase());
  if (env.TASK_HANDOFF_PRIVATE_CONFIG_LOADED === "1") return AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT;
  const filePath = privateConfigFilePath(env);
  if (!filePath || !fs.existsSync(filePath)) return AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT;
  const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  return parse(root.aiSessionNextInputSuggestionReasoningEffort);
}

export function readControlledPrivateAiSessionNextInputSuggestionModelSelection(
  env: NodeJS.ProcessEnv = process.env,
): AiSessionEntityModelSelection | undefined {
  const parse = (value: unknown) => AiSessionEntityModelSelectionSchema.safeParse(value).data;
  const projected = env.TASK_HANDOFF_PRIVATE_AI_SESSION_NEXT_INPUT_SUGGESTION_MODEL_SELECTION_JSON;
  if (projected !== undefined) {
    try {
      return parse(JSON.parse(projected));
    } catch {
      return undefined;
    }
  }
  if (env.TASK_HANDOFF_PRIVATE_CONFIG_LOADED === "1") return undefined;
  const filePath = privateConfigFilePath(env);
  if (!filePath || !fs.existsSync(filePath)) return undefined;
  const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  return parse(root.aiSessionNextInputSuggestionModelSelection);
}

/**
 * Session selections are stored model identities that may have been removed
 * since the session last ran. A switch target is a fresh caller choice. The two
 * must not share one error meaning: only the resume/send path may claim that
 * "the model previously selected for this session" disappeared.
 */
export type ControlledPrivateModelSelectionIntent = "session" | "target";

export type ControlledBuiltinModelSelectionOptions = {
  enabled: boolean;
  /** Gate a caller choice by the current instance/agent state. */
  verify?: (selection: AiSessionBuiltinModelSelection) => void;
};

export type ControlledPrivateModelSelectionOptions = {
  intent?: ControlledPrivateModelSelectionIntent;
  builtin?: ControlledBuiltinModelSelectionOptions;
};

function previouslySelectedModelUnavailable(code: "AI_SESSION_MODEL_ENTITY_UNAVAILABLE" | "AI_SESSION_MODEL_NAME_UNAVAILABLE") {
  return Object.assign(new Error("The model previously selected for this session is no longer available. Select another model to continue."), {
    code,
    statusCode: 409,
  });
}

function modelTargetUnavailable() {
  return Object.assign(new Error("The selected model has not taken effect in this running instance. Try again in a moment, or restart the instance to apply the latest model configuration."), {
    code: "AI_SESSION_MODEL_TARGET_UNAVAILABLE",
    statusCode: 409,
  });
}

export function resolveControlledPrivateModelSelection(
  catalog: InstancePrivateModelCatalog | undefined,
  agent: string,
  requested?: AiSessionModelSelection,
  options: ControlledPrivateModelSelectionOptions = {},
) {
  if (requested && !isAiSessionModelSelectionAllowedForAgent(requested, agent)) {
    throw Object.assign(new Error(`${agent} does not support the selected built-in model provider.`), {
      code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
      statusCode: 409,
    });
  }
  if (requested && isAiSessionBuiltinModelSelection(requested)) {
    if (!options.builtin?.enabled) {
      throw Object.assign(new Error("The selected built-in provider is not enabled on this instance."), {
        code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
        statusCode: 409,
      });
    }
    options.builtin.verify?.(requested);
    // The stable executable name is the caller's selection; no private model
    // entity participates in a built-in route.
    return {
      builtinProvider: requested.builtinProvider,
      modelName: requested.modelName,
      modelUpstreamName: requested.modelUpstreamName,
    } satisfies AiSessionBuiltinModelSelection;
  }
  const requestedEntity = requested && isAiSessionEntityModelSelection(requested) ? requested : undefined;
  const protocols: readonly string[] = agent === "codex" ? ["openai-responses"]
    : agent === "claude" ? ["anthropic-messages"]
      : agent === "opencode" ? ["openai-chat-completions"]
        : acpAgentProtocols(agent);
  if (!protocols.length) return undefined;
  if (!catalog) {
    if (requestedEntity) throw Object.assign(new Error("The model configuration is not loaded by this instance. Restart the instance to apply the latest model configuration."), {
      code: "AI_SESSION_MODEL_CATALOG_UNAVAILABLE",
      statusCode: 409,
    });
    return undefined;
  }
  const entities = catalog.entities.filter((entity) => protocols.some((protocol) => (entity.protocols as readonly string[]).includes(protocol)));
  const entity = requestedEntity
    ? entities.find((candidate) => candidate.id === requestedEntity.modelEntityId)
    : entities[0];
  if (!entity) {
    if (!requestedEntity) return undefined;
    throw options.intent === "target"
      ? modelTargetUnavailable()
      : previouslySelectedModelUnavailable("AI_SESSION_MODEL_ENTITY_UNAVAILABLE");
  }
  const names = entity.modelNames.slice().sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));
  // The stable identity wins over the display label, so a session recorded
  // before the model was renamed still resolves to the same model and reports
  // the entry's current label back to the caller.
  const entry = requestedEntity
    ? names.find((candidate) => requestedEntity.modelUpstreamName && modelNameEntryIdentity(candidate) === requestedEntity.modelUpstreamName)
      // `modelName` is normally the display label, but a client (for example the
      // CLI) may only know the stable upstream name; accept it here too, identity
      // first, so selecting by the id clients are configured with never fails.
      ?? names.find((candidate) => modelNameEntryIdentity(candidate) === requestedEntity.modelName)
      ?? names.find((candidate) => candidate.name === requestedEntity.modelName)
    : names[0];
  if (!entry) {
    throw options.intent === "target"
      ? modelTargetUnavailable()
      : previouslySelectedModelUnavailable("AI_SESSION_MODEL_NAME_UNAVAILABLE");
  }
  return { modelEntityId: entity.id, modelName: entry.name, modelUpstreamName: modelNameEntryIdentity(entry) };
}

export function resolveControlledNextInputSuggestionModelSelection(
  catalog: InstancePrivateModelCatalog | undefined,
  requested: AiSessionEntityModelSelection,
) {
  if (!catalog) {
    throw Object.assign(new Error("The model configuration is not loaded by this instance."), {
      code: "AI_SESSION_NEXT_INPUT_SUGGESTION_MODEL_UNAVAILABLE",
      statusCode: 409,
    });
  }
  const entity = catalog.entities.find((candidate) => candidate.id === requested.modelEntityId
    && (candidate.protocols.includes("openai-responses") || candidate.protocols.includes("openai-chat-completions")));
  const names = entity?.modelNames.slice().sort((left, right) => left.order - right.order || left.name.localeCompare(right.name)) || [];
  const entry = names.find((candidate) => requested.modelUpstreamName && modelNameEntryIdentity(candidate) === requested.modelUpstreamName)
    ?? names.find((candidate) => modelNameEntryIdentity(candidate) === requested.modelName)
    ?? names.find((candidate) => candidate.name === requested.modelName);
  if (!entity || !entry) {
    throw Object.assign(new Error("The custom suggestion model is not assigned to this instance."), {
      code: "AI_SESSION_NEXT_INPUT_SUGGESTION_MODEL_UNAVAILABLE",
      statusCode: 400,
    });
  }
  return { modelEntityId: entity.id, modelName: entry.name, modelUpstreamName: modelNameEntryIdentity(entry) };
}

function parseControlledPrivateModelCatalog(value: unknown, env: NodeJS.ProcessEnv) {
  const catalog = parseInstancePrivateModelCatalog(value);
  const instanceId = env.TASK_HANDOFF_INSTANCE_ID?.trim();
  if (instanceId && catalog.instanceId !== instanceId) {
    throw Object.assign(new Error("Private model catalog instance identity does not match this runtime."), {
      code: "PRIVATE_MODEL_CATALOG_IDENTITY_MISMATCH",
    });
  }
  return catalog;
}
