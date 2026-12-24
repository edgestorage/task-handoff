import {
  aiSessionMessageForMentionSpans,
  type AiSessionReference,
} from "@task-handoff/protocol/ai-sessions";
import { mentionCandidateKey, mentionTokenAt, type ComposerMentionCandidate } from "@task-handoff/control-plane-client";
export { mentionCandidateKey, mentionTokenAt, mergeMentionCandidates, sortMentionCandidates, type AiSessionMentionToken, type ComposerMentionCandidate } from "@task-handoff/control-plane-client";

export type AiSessionMentionPreview = {
  status: string;
  cwd?: string;
  url?: string;
  targetId?: string;
  pageHost?: string;
};

export type AiSessionMentionBinding = {
  id: string;
  token: string;
  start: number;
  end: number;
  reference: AiSessionReference;
  preview?: AiSessionMentionPreview;
};

export function mentionCandidateIndex(candidates: readonly ComposerMentionCandidate[], activeKey: string) {
  if (!activeKey) return 0;
  const index = candidates.findIndex((candidate) => mentionCandidateKey(candidate) === activeKey);
  return index >= 0 ? index : 0;
}

const STRUCTURED_KINDS = new Set(["plugin", "skill", "app", "terminal", "instance", "ai-session", "browser-tab"]);

export function reconcileMentionBindings(value: string, bindings: AiSessionMentionBinding[]) {
  let end = 0;
  return [...bindings].sort((left, right) => left.start - right.start).filter((binding) => {
    if (!Number.isInteger(binding.start) || binding.start < end || !binding.token || /[\r\n]/.test(binding.token)
      || binding.end !== binding.start + binding.token.length || value.slice(binding.start, binding.end) !== binding.token) return false;
    end = binding.end;
    return true;
  });
}

export function replaceMentionToken(input: {
  value: string;
  cursor: number;
  trigger: string;
  candidate: ComposerMentionCandidate;
  bindings: AiSessionMentionBinding[];
  bindReference?: boolean;
}) {
  const active = mentionTokenAt(input.value, input.cursor, input.trigger);
  if (!active) return undefined;
  const structured = STRUCTURED_KINDS.has(input.candidate.kind) || input.bindReference === true;
  const token = structured ? `${input.trigger}${mentionLabel(input.candidate.name)}` : input.candidate.path;
  const needsSpace = active.end >= input.value.length || !/\s/.test(input.value[active.end] || "");
  const inserted = `${token}${needsSpace ? " " : ""}`;
  const value = `${input.value.slice(0, active.start)}${inserted}${input.value.slice(active.end)}`;
  const delta = inserted.length - (active.end - active.start);
  const retained = input.bindings.flatMap((binding) => {
    if (binding.end <= active.start) return [binding];
    if (binding.start >= active.end) return [{ ...binding, start: binding.start + delta, end: binding.end + delta }];
    return [];
  });
  if (structured) {
    retained.push({
      id: `mention_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      token,
      start: active.start,
      end: active.start + token.length,
      reference: {
        kind: input.candidate.kind as AiSessionReference["kind"],
        name: input.candidate.name,
        path: input.candidate.path,
      } as AiSessionReference,
      ...mentionCandidatePreview(input.candidate),
    });
  }
  return { value, cursor: active.start + inserted.length, bindings: retained.sort((a, b) => a.start - b.start) };
}

export function insertMentionCandidate(input: {
  value: string;
  cursor: number;
  trigger: string;
  candidate: ComposerMentionCandidate;
  bindReference?: boolean;
}) {
  const cursor = Math.max(0, Math.min(input.cursor, input.value.length));
  const structured = STRUCTURED_KINDS.has(input.candidate.kind) || input.bindReference === true;
  const token = structured ? `${input.trigger}${mentionLabel(input.candidate.name)}` : input.candidate.path;
  const prefix = cursor > 0 && !/\s/.test(input.value[cursor - 1] || "") ? " " : "";
  const suffix = cursor >= input.value.length || !/\s/.test(input.value[cursor] || "") ? " " : "";
  const inserted = `${prefix}${token}${suffix}`;
  const tokenStart = cursor + prefix.length;
  const tokenEnd = tokenStart + token.length;
  const binding: AiSessionMentionBinding | undefined = structured
    ? {
        id: `mention_${Date.now()}_${Math.random().toString(16).slice(2)}`,
        token,
        start: tokenStart,
        end: tokenEnd,
        reference: {
          kind: input.candidate.kind as AiSessionReference["kind"],
          name: input.candidate.name,
          path: input.candidate.path,
        } as AiSessionReference,
        ...mentionCandidatePreview(input.candidate),
      }
    : undefined;
  return {
    value: `${input.value.slice(0, cursor)}${inserted}${input.value.slice(cursor)}`,
    cursor: cursor + inserted.length,
    inserted,
    binding,
  };
}

export function withoutAutomaticMention(value: string, bindings: AiSessionMentionBinding[], automaticId?: string) {
  const automatic = automaticId && bindings.find((binding) => binding.id === automaticId);
  if (!automatic) return { value, bindings };
  const end = automatic.end + Number(value[automatic.end] === " ");
  const length = end - automatic.start;
  return {
    value: value.slice(0, automatic.start) + value.slice(end),
    bindings: bindings.filter((binding) => binding !== automatic).map((binding) => binding.start < end
      ? binding
      : { ...binding, start: binding.start - length, end: binding.end - length }),
  };
}

export function mentionMessageForBindings(value: string, bindings: AiSessionMentionBinding[]) {
  return aiSessionMessageForMentionSpans(value, reconcileMentionBindings(value, bindings));
}

export function referencesForBindings(value: string, bindings: AiSessionMentionBinding[]) {
  return mentionMessageForBindings(value, bindings).references;
}

function mentionLabel(name: string) {
  return name.trim().replace(/\s+/g, "-");
}

function mentionCandidatePreview(candidate: ComposerMentionCandidate) {
  if (candidate.kind === "terminal" || candidate.kind === "ai-session") {
    return { preview: { status: candidate.status, cwd: candidate.cwd } };
  }
  if (candidate.kind === "browser-tab") {
    return {
      preview: {
        status: candidate.status,
        url: candidate.url,
        targetId: candidate.targetId,
        pageHost: candidate.pageHost,
      },
    };
  }
  return {};
}
