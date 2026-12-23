import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import TOML from "@iarna/toml";
import { atomicWriteFileSync } from "@task-handoff/core/storage/atomic-write";
import { createManagedBackupSync, pruneManagedBackupsSync } from "@task-handoff/core/storage/managed-file-backup";
import {
  instancePrivateModelCatalogBaseUrl,
  relayInstancePrivateModelCatalog,
  modelNameEntryIdentity,
  selectModelNameEntry,
  type InstancePrivateModelCatalog,
} from "@task-handoff/core/core/instance-private-model-catalog";
import type { ControlledPrivateModelCatalog } from "./private-model-catalog";
import type { CodexInstanceSettings } from "@task-handoff/protocol/control-plane";

type ConfigObject = Record<string, unknown>;
type TomlMap = ReturnType<typeof TOML.parse>;

export type ManagedCodexModelConfigResult = {
  applied: boolean;
  configPath?: string;
  authPath?: string;
  backupPath?: string;
  model?: string;
  modelProvider?: string;
  providerEnvironment?: Record<string, string>;
};

export type ManagedCodexModelConfigOptions = {
  codexBuiltinProviderEnabled?: boolean;
};

const MANAGED_PROVIDER_PREFIX = "task-handoff-";

export function codexProviderId(modelEntityId: string) {
  return `${MANAGED_PROVIDER_PREFIX}${modelEntityId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`;
}

function codexProviderApiKeyEnvName(modelEntityId: string) {
  return `TASK_HANDOFF_CODEX_PROVIDER_${codexProviderId(modelEntityId).toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_API_KEY`;
}

function codexEntities(catalog: ControlledPrivateModelCatalog | undefined) {
  return (catalog?.entities || []).filter((entity) => entity.protocols.includes("openai-responses"));
}

/**
 * Provider credentials for Codex. Direct catalogs carry the upstream key;
 * relay catalogs only receive the instance's own long-lived credential, which
 * is already provisioned in the instance environment.
 */
export function codexProviderEnvironment(
  catalog: ControlledPrivateModelCatalog | undefined,
  env: NodeJS.ProcessEnv = process.env,
) {
  const relayCredential = relayInstancePrivateModelCatalog(catalog)
    ? (env.TASK_HANDOFF_REGISTRATION_TOKEN || "").trim()
    : "";
  return Object.fromEntries(codexEntities(catalog).flatMap((entity) => {
    const key = relayInstancePrivateModelCatalog(catalog)
      ? relayCredential
      : (entity as { key?: string }).key;
    return key ? [[codexProviderApiKeyEnvName(entity.id), key]] : [];
  }));
}

/** Provider base URL for a Codex entity in either catalog version. */
export function codexEntityBaseUrl(catalog: ControlledPrivateModelCatalog | undefined, entityId: string) {
  return instancePrivateModelCatalogBaseUrl(catalog as InstancePrivateModelCatalog, entityId, "openai-responses");
}

function codexHome(env: NodeJS.ProcessEnv) {
  const configured = env.CODEX_HOME?.trim();
  return path.resolve(configured || path.join(env.HOME || os.homedir(), ".codex"));
}

function asConfigObject(value: unknown): ConfigObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ConfigObject) : {};
}

function readConfig(configPath: string) {
  try {
    const contents = fs.readFileSync(configPath, "utf8");
    return {
      contents,
      config: asConfigObject(contents.trim() ? TOML.parse(contents) : {}),
    };
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { contents: "", config: {} as ConfigObject };
    }
    throw Object.assign(
      new Error(`Codex config could not be read or parsed at ${configPath}: ${error instanceof Error ? error.message : String(error)}`),
      { code: "CODEX_MODEL_CONFIG_INVALID" },
    );
  }
}

function atomicWrite(filePath: string, contents: string) {
  atomicWriteFileSync(filePath, contents);
}

type LegacyCodexAuthSnapshot =
  | { kind: "missing" }
  | { kind: "api-key"; apiKey?: string }
  | { kind: "other" };

function inspectLegacyCodexAuth(authPath: string): LegacyCodexAuthSnapshot {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(authPath);
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { kind: "missing" };
    }
    return { kind: "other" };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return { kind: "other" };
  try {
    const parsed = JSON.parse(fs.readFileSync(authPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { kind: "other" };
    const record = parsed as Record<string, unknown>;
    if (record.auth_mode !== "apikey") return { kind: "other" };
    return {
      kind: "api-key",
      apiKey: typeof record.OPENAI_API_KEY === "string" ? record.OPENAI_API_KEY : undefined,
    };
  } catch {
    return { kind: "other" };
  }
}

function normalizedBaseUrl(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
}

/**
 * Applies the instance-selected Codex model to the user's durable Codex config.
 * This intentionally updates config.toml rather than relying on non-standard
 * model/base-url environment variables, so manually launched Codex sessions use
 * the same instance-level selection.
 */
export function applyManagedCodexModelConfig(
  env: NodeJS.ProcessEnv = process.env,
  catalog?: ControlledPrivateModelCatalog,
  settings?: CodexInstanceSettings,
  options: ManagedCodexModelConfigOptions = {},
): ManagedCodexModelConfigResult {
  if (env.TASK_HANDOFF_CONTROL_MODE !== "controlled") {
    return { applied: false };
  }
  const builtinEnabled = options.codexBuiltinProviderEnabled === true;
  // Entities without a provider base URL (for example a relay catalog whose
  // instance does not declare the Responses protocol) must not become the
  // default provider.
  const entities = codexEntities(catalog).filter((entity) => codexEntityBaseUrl(catalog, entity.id));
  const defaultEntity = entities[0];
  const defaultEntry = defaultEntity?.modelNames.slice().sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))[0];
  // Codex is configured with the stable upstream name, not the display label,
  // so an operator renaming a label never rewrites the Codex config.
  const defaultIdentity = defaultEntry ? modelNameEntryIdentity(defaultEntry) : undefined;
  const model = defaultIdentity || (env.TASK_HANDOFF_CODEX_MODEL || "").trim();
  const baseUrl = (env.TASK_HANDOFF_CODEX_BASE_URL || "").trim();
  const apiKey = (env.OPENAI_API_KEY || "").trim();
  const hasManagedModel = catalog ? Boolean(defaultEntity && model) : Boolean(model && baseUrl && apiKey);
  const home = codexHome(env);
  const configPath = path.join(home, "config.toml");
  const authPath = path.join(home, "auth.json");
  const legacyAuth = !builtinEnabled && hasManagedModel && !catalog && apiKey
    ? inspectLegacyCodexAuth(authPath)
    : undefined;
  const preserveLegacyAuth = legacyAuth?.kind === "other";
  const applyManagedModel = hasManagedModel && !preserveLegacyAuth;
  if (!builtinEnabled && !applyManagedModel && !settings) {
    return { applied: false };
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(home, 0o700);
  // Retain a bounded history even when this apply is a no-op, so instances
  // that predate backup retention converge on their next start.
  pruneManagedBackupsSync(configPath);
  let applied = false;
  if (!builtinEnabled && applyManagedModel && !catalog && apiKey) {
    const currentKey = legacyAuth?.kind === "api-key" ? legacyAuth.apiKey || "" : "";
    if (currentKey !== apiKey) {
      atomicWrite(authPath, `${JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: apiKey }, null, 2)}\n`);
      applied = true;
    }
  }

  const current = readConfig(configPath);
  const providerEnvironment = codexProviderEnvironment(catalog, env);
  const configuredModelProvider = defaultEntity ? codexProviderId(defaultEntity.id) : "openai";
  const existingProviders = asConfigObject(current.config.model_providers);
  const retainedProviders = Object.fromEntries(Object.entries(existingProviders).filter(([id]) => !id.startsWith(MANAGED_PROVIDER_PREFIX)));
  const managedProviders = Object.fromEntries(entities.map((entity) => {
    const baseUrl = codexEntityBaseUrl(catalog, entity.id) as string;
    const providerId = codexProviderId(entity.id);
    const envKey = codexProviderApiKeyEnvName(entity.id);
    return [providerId, {
      name: `TaskHandoff ${entity.id}`,
      base_url: baseUrl,
      env_key: envKey,
      wire_api: "responses",
    }];
  }));
  const next: ConfigObject = { ...current.config };
  if (builtinEnabled) {
    delete next.model;
    next.model_provider = "openai";
    if (current.config.cli_auth_credentials_store === undefined) {
      next.cli_auth_credentials_store = "file";
    }
    const nextProviders = { ...retainedProviders, ...managedProviders };
    if (Object.keys(nextProviders).length > 0) next.model_providers = nextProviders;
    else delete next.model_providers;
    const managedBaseUrls = new Set<string>();
    const rememberBaseUrl = (value: unknown) => {
      const normalized = normalizedBaseUrl(value);
      if (normalized) managedBaseUrls.add(normalized);
    };
    rememberBaseUrl(baseUrl);
    for (const entity of entities) rememberBaseUrl(codexEntityBaseUrl(catalog, entity.id));
    for (const [id, provider] of Object.entries(existingProviders)) {
      if (id.startsWith(MANAGED_PROVIDER_PREFIX)) rememberBaseUrl(asConfigObject(provider).base_url);
    }
    if (managedBaseUrls.has(normalizedBaseUrl(next.openai_base_url))) delete next.openai_base_url;
  } else if (applyManagedModel) {
    next.model = model;
    next.model_provider = configuredModelProvider;
    if (catalog) {
      next.model_providers = { ...retainedProviders, ...managedProviders };
    } else {
      next.openai_base_url = baseUrl;
    }
  }
  if (settings) applyManagedSettings(next, settings, catalog);
  const customDefault = builtinEnabled && defaultEntity && defaultIdentity
    ? { model: defaultIdentity, modelProvider: codexProviderId(defaultEntity.id) }
    : undefined;
  const resultModel = builtinEnabled ? customDefault?.model : model || undefined;
  const resultModelProvider = builtinEnabled
    ? customDefault?.modelProvider || "openai"
    : applyManagedModel ? configuredModelProvider : undefined;
  if (isDeepStrictEqual(current.config, next)) {
    return { applied, configPath, authPath, model: resultModel, modelProvider: resultModelProvider, providerEnvironment };
  }
  let backupPath: string | undefined;
  if (current.contents) {
    backupPath = createManagedBackupSync(configPath);
  }
  atomicWrite(configPath, TOML.stringify(next as TomlMap));
  return { applied: true, configPath, authPath, backupPath, model: resultModel, modelProvider: resultModelProvider, providerEnvironment };
}

function applyManagedSettings(config: ConfigObject, settings: CodexInstanceSettings, catalog?: ControlledPrivateModelCatalog) {
  delete config.model_verbosity;
  delete config.personality;
  if (settings.modelVerbosity) config.model_verbosity = settings.modelVerbosity;
  if (settings.personality) config.personality = settings.personality;

  const agents = { ...asConfigObject(config.agents) };
  for (const key of ["enabled", "max_concurrent_threads_per_session", "default_subagent_model", "default_subagent_reasoning_effort"]) {
    delete agents[key];
  }
  agents.enabled = settings.multiAgent.enabled;
  if (settings.multiAgent.maxConcurrentThreads !== undefined) {
    agents.max_concurrent_threads_per_session = settings.multiAgent.maxConcurrentThreads;
  }
  if (settings.multiAgent.defaultModel) {
    const defaultModel = settings.multiAgent.defaultModel;
    const entity = catalog?.entities.find((candidate) => candidate.id === defaultModel.modelEntityId
      && candidate.protocols.includes("openai-responses"));
    // Resolve by stable identity first: a subagent pinned before the model was
    // renamed must keep working and be written out under its current label.
    const entry = entity && (selectModelNameEntry(entity.modelNames, defaultModel.modelUpstreamName ?? defaultModel.modelName)
      ?? selectModelNameEntry(entity.modelNames, defaultModel.modelName));
    if (!entry) {
      throw Object.assign(new Error("The configured Codex subagent model is not assigned to this instance."), {
        code: "CODEX_SUBAGENT_MODEL_UNAVAILABLE",
      });
    }
    // The subagent default follows the same stable identity as the main model.
    agents.default_subagent_model = modelNameEntryIdentity(entry);
  }
  if (settings.multiAgent.defaultReasoningEffort) {
    agents.default_subagent_reasoning_effort = settings.multiAgent.defaultReasoningEffort;
  }
  config.agents = agents;
}
