import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";
import {
  downloadVerifiedArtifact,
  extractTarGzArtifact,
  fetchHttpsText,
} from "@task-handoff/runtime-shared/archive-artifact";
import {
  DEFAULT_ASSISTANT_PROFILE_KEY_ID,
  DEFAULT_ASSISTANT_PROFILE_PUBLIC_KEY,
  DEFAULT_ASSISTANT_PROFILE_URL,
  AssistantProfileManifestSchema,
  AssistantProfileSignatureSchema,
  type AssistantProfileManifest,
  type InstalledAssistantProfile,
} from "./schema.ts";
import {
  assistantProfilePaths,
  installAssistantProfile,
  loadInstalledAssistantProfile,
  readVerifiedAssistantProfileDirectory,
  verifyAssistantProfileBundle,
  type LoadedAssistantProfile,
} from "./store.ts";
import { sha256 } from "./digest.ts";
import { prepareAssistantWorkspace } from "../assistant-workspace.ts";

const DEFAULT_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 30_000;
const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;

export type AssistantProfileManagerOptions = {
  workspacePath: string;
  baselineDir: string;
  nodeAgentVersion: string;
  url?: string;
  publicKey?: string;
  keyId?: string;
  fetchImpl?: typeof fetch;
  refreshIntervalMs?: number;
  initialDelayMs?: number;
  now?: () => Date;
  log?: (message: string, details?: Record<string, unknown>) => void;
};

export type AssistantProfileRefreshResult =
  | { status: "disabled"; reason: string }
  | { status: "unchanged"; profileVersion: string }
  | { status: "updated"; profileVersion: string }
  | { status: "incompatible"; profileVersion: string; minNodeAgentVersion: string }
  | { status: "failed"; error: string };

type AssistantProfileState = {
  ready: boolean;
  initializedAt?: string;
  lastCheckedAt?: string;
  lastError?: string;
  nextCheckAt?: string;
  consecutiveFailures: number;
};

function loadPublicKey(value: string | undefined) {
  if (!value?.trim()) return undefined;
  const raw = value.trim();
  if (raw.includes("-----BEGIN")) return crypto.createPublicKey({ key: raw.replaceAll("\\n", "\n"), format: "pem" });
  return crypto.createPublicKey({ key: Buffer.from(raw, "base64"), format: "der", type: "spki" });
}

function signatureUrl(manifestUrl: string) {
  return manifestUrl.endsWith("/manifest.json")
    ? `${manifestUrl.slice(0, -"manifest.json".length)}manifest.sig`
    : `${manifestUrl}.sig`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export class AssistantProfileManager {
  private readonly options: AssistantProfileManagerOptions;
  private readonly url?: string;
  private readonly publicKey?: crypto.KeyObject;
  private readonly keyId: string;
  private current?: LoadedAssistantProfile;
  private initialization?: Promise<LoadedAssistantProfile>;
  private refresh?: Promise<AssistantProfileRefreshResult>;
  private timer?: ReturnType<typeof setTimeout>;
  private state: AssistantProfileState = { ready: false, consecutiveFailures: 0 };

  constructor(options: AssistantProfileManagerOptions) {
    this.options = options;
    this.url = options.url?.trim() || process.env.TASK_HANDOFF_ASSISTANT_PROFILE_URL?.trim() || DEFAULT_ASSISTANT_PROFILE_URL;
    const configuredPublicKey = options.publicKey?.trim() || process.env.TASK_HANDOFF_ASSISTANT_PROFILE_PUBLIC_KEY?.trim() || DEFAULT_ASSISTANT_PROFILE_PUBLIC_KEY;
    this.publicKey = loadPublicKey(configuredPublicKey);
    this.keyId = options.keyId?.trim() || process.env.TASK_HANDOFF_ASSISTANT_PROFILE_KEY_ID?.trim() || DEFAULT_ASSISTANT_PROFILE_KEY_ID;
  }

  async initialize() {
    if (this.current) return this.current;
    if (this.initialization) return this.initialization;
    this.initialization = this.doInitialize().finally(() => {
      this.initialization = undefined;
    });
    return this.initialization;
  }

  private async doInitialize() {
    prepareAssistantWorkspace(this.options.workspacePath);
    const installed = loadInstalledAssistantProfile(this.options.workspacePath);
    if (installed) {
      this.current = installed;
      this.state = {
        ...this.state,
        ready: true,
        initializedAt: installed.record.installedAt,
        lastError: undefined,
      };
      this.log("assistant profile loaded", {
        source: installed.record.source,
        profileVersion: installed.record.profileVersion,
      });
      return installed;
    }
    const baseline = readVerifiedAssistantProfileDirectory(this.options.baselineDir);
    const loaded = installAssistantProfile(this.options.workspacePath, baseline);
    this.current = loaded;
    this.state = {
      ...this.state,
      ready: true,
      initializedAt: loaded.record.installedAt,
      lastError: undefined,
    };
    this.log("assistant profile baseline installed", {
      profileVersion: loaded.record.profileVersion,
      skills: loaded.record.skills.map((skill) => skill.name),
    });
    return loaded;
  }

  currentPrompt() {
    if (!this.current) {
      throw Object.assign(new Error(this.state.lastError
        ? `The TH Assistant profile is unavailable: ${this.state.lastError}`
        : "The TH Assistant profile is not initialized."), {
        code: "ASSISTANT_PROFILE_UNAVAILABLE",
        statusCode: 503,
      });
    }
    return this.current.prompt;
  }

  status() {
    const record = this.current?.record;
    return {
      ...this.state,
      updateConfigured: Boolean(this.url && this.publicKey),
      ...(record ? {
        source: record.source,
        profileVersion: record.profileVersion,
        skills: record.skills.map((skill) => skill.name),
        installedAt: record.installedAt,
      } : {}),
    };
  }

  start() {
    if (!this.url || !this.publicKey || this.timer) return;
    this.schedule(this.options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.state.nextCheckAt = undefined;
  }

  async refreshNow() {
    if (this.refresh) return this.refresh;
    this.refresh = this.doRefresh().finally(() => {
      this.refresh = undefined;
    });
    return this.refresh;
  }

  private async doRefresh(): Promise<AssistantProfileRefreshResult> {
    if (!this.url || !this.publicKey) {
      return { status: "disabled", reason: "Remote assistant-profile updates require a URL and public key." };
    }
    await this.initialize();
    const current = this.current!.record;
    const checkedAt = this.now().toISOString();
    this.state.lastCheckedAt = checkedAt;
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (current.remoteEtag) headers["if-none-match"] = current.remoteEtag;
      const manifestResponse = await fetchHttpsText({
        url: this.url,
        fetcher: this.options.fetchImpl,
        headers,
        maxBytes: 1024 * 1024,
        timeoutMs: 15_000,
      });
      if (manifestResponse.status === 304) {
        this.state.lastError = undefined;
        this.state.consecutiveFailures = 0;
        return { status: "unchanged", profileVersion: current.profileVersion };
      }
      const manifestSha256 = sha256(manifestResponse.body);
      const signatureResponse = await fetchHttpsText({
        url: signatureUrl(this.url),
        fetcher: this.options.fetchImpl,
        headers: { accept: "application/json" },
        maxBytes: 64 * 1024,
        timeoutMs: 15_000,
      });
      const signature = AssistantProfileSignatureSchema.parse(JSON.parse(signatureResponse.body));
      if (signature.keyId !== this.keyId) {
        throw new Error(`Assistant profile signature key ${signature.keyId} is not trusted.`);
      }
      if (signature.manifestSha256 !== manifestSha256) {
        throw new Error("Assistant profile signature digest does not match the manifest.");
      }
      if (!crypto.verify(null, Buffer.from(manifestResponse.body), this.publicKey, Buffer.from(signature.signature, "base64"))) {
        throw new Error("Assistant profile signature verification failed.");
      }
      const manifest = AssistantProfileManifestSchema.parse(JSON.parse(manifestResponse.body));
      if (semver.lte(manifest.profileVersion, current.profileVersion)) {
        this.state.lastError = undefined;
        this.state.consecutiveFailures = 0;
        return { status: "unchanged", profileVersion: current.profileVersion };
      }
      if (semver.lt(this.options.nodeAgentVersion, manifest.minNodeAgentVersion)) {
        this.log("assistant profile update skipped", {
          profileVersion: manifest.profileVersion,
          minNodeAgentVersion: manifest.minNodeAgentVersion,
          nodeAgentVersion: this.options.nodeAgentVersion,
        });
        return {
          status: "incompatible",
          profileVersion: manifest.profileVersion,
          minNodeAgentVersion: manifest.minNodeAgentVersion,
        };
      }
      if (!manifest.bundle) throw new Error("Assistant profile update has no bundle.");
      const paths = assistantProfilePaths(this.options.workspacePath);
      fs.mkdirSync(paths.staging, { recursive: true, mode: 0o700 });
      const staging = fs.mkdtempSync(path.join(paths.staging, "profile-"));
      try {
        const artifact = path.join(staging, "profile.tar.gz");
        const extracted = path.join(staging, "root");
        const downloaded = await downloadVerifiedArtifact({
          url: manifest.bundle.url,
          destination: artifact,
          fetcher: this.options.fetchImpl,
          sha256: manifest.bundle.sha256,
          maxArtifactBytes: manifest.bundle.sizeBytes,
        });
        if (downloaded.bytes !== manifest.bundle.sizeBytes) {
          throw new Error(`Assistant profile bundle size ${downloaded.bytes} does not match the signed size ${manifest.bundle.sizeBytes}.`);
        }
        fs.mkdirSync(extracted, { recursive: true, mode: 0o700 });
        await extractTarGzArtifact(artifact, extracted, {
          rootDirectory: "profile",
          includePrefixes: ["prompt", "skills"],
          maxArtifactBytes: manifest.bundle.sizeBytes,
        });
        const verified = verifyAssistantProfileBundle(extracted, manifest, {
          sourceManifestSha256: manifestSha256,
          bundleSha256: manifest.bundle.sha256,
          ...(manifestResponse.etag ? { remoteEtag: manifestResponse.etag } : {}),
        });
        this.current = installAssistantProfile(this.options.workspacePath, verified, current);
        this.state.ready = true;
        this.state.lastError = undefined;
        this.state.consecutiveFailures = 0;
        this.log("assistant profile updated", {
          profileVersion: this.current.record.profileVersion,
          skills: this.current.record.skills.map((skill) => skill.name),
        });
        return { status: "updated", profileVersion: this.current.record.profileVersion };
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    } catch (error) {
      const message = errorMessage(error);
      this.state.lastError = message;
      this.state.consecutiveFailures += 1;
      this.log("assistant profile update failed", { error: message });
      return { status: "failed", error: message };
    }
  }

  private schedule(delayMs: number) {
    if (this.timer) clearTimeout(this.timer);
    const interval = this.options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
    const boundedDelay = Math.max(1_000, Math.min(delayMs, MAX_BACKOFF_MS));
    this.state.nextCheckAt = new Date(this.now().getTime() + boundedDelay).toISOString();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refreshNow().then(() => {
        const failures = this.state.consecutiveFailures;
        const backoff = failures > 0
          ? Math.min(interval * (2 ** Math.min(failures, 3)), MAX_BACKOFF_MS)
          : interval;
        const jitter = Math.floor(Math.max(1, backoff) * 0.1 * Math.random());
        this.schedule(backoff + jitter);
      });
    }, boundedDelay);
    this.timer.unref?.();
  }

  private now() {
    return this.options.now?.() ?? new Date();
  }

  private log(message: string, details?: Record<string, unknown>) {
    this.options.log?.(message, details);
  }
}

export function resolveAssistantProfileBaselineDir(options: {
  override?: string;
  moduleUrl?: string;
  cwd?: string;
}) {
  const configured = options.override?.trim() || process.env.TASK_HANDOFF_ASSISTANT_PROFILE_DIR?.trim();
  if (configured) return path.resolve(configured);
  const moduleDir = options.moduleUrl ? path.dirname(fileURLToPath(options.moduleUrl)) : __dirname;
  const candidates = [
    path.resolve(moduleDir, "../../assistant-profile"),
    path.resolve(moduleDir, "../assistant-profile"),
    path.resolve(options.cwd || process.cwd(), "assistant-profile"),
    path.resolve(options.cwd || process.cwd(), "packages/node-agent/assistant-profile"),
  ];
  return candidates.find((candidate) => fs.existsSync(path.join(candidate, "profile.json"))) || candidates[0]!;
}
