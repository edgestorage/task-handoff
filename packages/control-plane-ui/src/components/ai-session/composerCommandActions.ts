import {
  AI_SESSION_COMMANDS,
  type AiSessionCommandCandidate,
} from "@task-handoff/control-plane-client";
import type { AiSessionCommandName } from "@task-handoff/protocol/ai-sessions";

export const AI_SESSION_COMPOSER_LOCAL_ACTIONS = [
  "side",
  "browser",
  "files",
  "diff",
  "resume",
  "terminal",
  "fork",
  "new",
] as const;

export type AiSessionComposerLocalActionName = (typeof AI_SESSION_COMPOSER_LOCAL_ACTIONS)[number];

type LocalActionDefinition = {
  descriptionKey: string;
  aliases?: readonly string[];
};

const LOCAL_ACTION_DEFINITIONS: Record<AiSessionComposerLocalActionName, LocalActionDefinition> = {
  side: {
    descriptionKey: "sessions.composer.side",
    aliases: ["btw"],
  },
  browser: {
    descriptionKey: "sessions.composer.browser",
  },
  files: { descriptionKey: "sessions.composer.filesAction" },
  diff: { descriptionKey: "sessions.composer.diff" },
  resume: { descriptionKey: "sessions.composer.resume" },
  terminal: { descriptionKey: "sessions.composer.terminalAction" },
  fork: { descriptionKey: "sessions.composer.fork" },
  new: { descriptionKey: "sessions.composer.newSession" },
};

export type AiSessionComposerCommandCandidate =
  | {
      key: string;
      kind: "local";
      selection: "execute";
      name: AiSessionComposerLocalActionName;
      descriptionKey: string;
    }
  | {
      key: string;
      kind: "provider";
      selection: "complete" | "execute";
      name: AiSessionCommandName;
      descriptionKey: string;
      requiresIdle?: boolean;
    };

export type AiSessionComposerLocalCommand = {
  action: AiSessionComposerLocalActionName;
  argument?: string;
};

export type AiSessionComposerActionAvailability = {
  session?: {
    lineage?: { kind?: "fork" | "subagent" | "side-chat" };
    actions?: {
      fork?: boolean;
      sideChat?: { ephemeral?: boolean };
    };
    cwd?: string;
  };
  sideChatContext?: boolean;
  browserAvailable?: boolean;
  terminalAvailable?: boolean;
};

function localActionCandidate(action: AiSessionComposerLocalActionName): AiSessionComposerCommandCandidate {
  const definition = LOCAL_ACTION_DEFINITIONS[action];
  return {
    key: `local:${action}`,
    kind: "local",
    selection: "execute",
    name: action,
    descriptionKey: definition.descriptionKey,
  };
}

function providerActionCandidate(command: AiSessionCommandCandidate): AiSessionComposerCommandCandidate {
  return {
    key: `provider:${command.name}`,
    kind: "provider",
    selection: command.name === "goal" ? "complete" : "execute",
    name: command.name,
    descriptionKey: command.descriptionKey,
    ...(command.requiresIdle ? { requiresIdle: true } : {}),
  };
}

export function aiSessionComposerLocalActions(input: AiSessionComposerActionAvailability): AiSessionComposerLocalActionName[] {
  const session = input.session;
  if (!session) return [];
  const available = new Set<AiSessionComposerLocalActionName>(["files", "diff", "resume", "new"]);
  if (input.browserAvailable === true) available.add("browser");
  if (input.terminalAvailable === true && Boolean(session.cwd)) available.add("terminal");
  if (session.actions?.fork === true) available.add("fork");
  if (
    input.sideChatContext === true
    && session.lineage?.kind !== "subagent"
    && session.lineage?.kind !== "side-chat"
    && session.actions?.sideChat?.ephemeral === true
  ) {
    available.add("side");
  }
  return AI_SESSION_COMPOSER_LOCAL_ACTIONS.filter((action) => available.has(action));
}

export function matchingComposerCommands(
  query: string,
  provider: string | undefined,
  localActions: readonly AiSessionComposerLocalActionName[] = [],
) {
  const normalized = query.trim().toLocaleLowerCase();
  const local = AI_SESSION_COMPOSER_LOCAL_ACTIONS
    .filter((action) => localActions.includes(action))
    .map(localActionCandidate);
  const providerCommands = provider === "codex" ? AI_SESSION_COMMANDS.map(providerActionCandidate) : [];
  return [...local, ...providerCommands].filter((command) => !normalized || command.name.startsWith(normalized));
}

function localActionForToken(token: string) {
  if ((AI_SESSION_COMPOSER_LOCAL_ACTIONS as readonly string[]).includes(token)) {
    return token as AiSessionComposerLocalActionName;
  }
  return AI_SESSION_COMPOSER_LOCAL_ACTIONS.find((action) => LOCAL_ACTION_DEFINITIONS[action].aliases?.includes(token));
}

export function parseComposerLocalCommand(
  value: string,
  trigger: string,
  localActions: readonly AiSessionComposerLocalActionName[] = [],
): AiSessionComposerLocalCommand | undefined {
  if (!trigger || !value.startsWith(trigger)) return undefined;
  const body = value.slice(trigger.length);
  const separator = body.search(/\s/);
  const token = separator < 0 ? body : body.slice(0, separator);
  const action = localActionForToken(token);
  if (!action || !localActions.includes(action)) return undefined;
  const argument = separator < 0 ? "" : body.slice(separator).trim();
  return { action, ...(argument ? { argument } : {}) };
}

export type AiSessionComposerBrowserTarget = { ok: true; url?: string } | { ok: false };

export function resolveComposerBrowserUrl(argument: string | undefined): AiSessionComposerBrowserTarget {
  const value = argument?.trim();
  if (!value) return { ok: true };
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false };
    return { ok: true, url: url.toString() };
  } catch {
    return { ok: false };
  }
}

