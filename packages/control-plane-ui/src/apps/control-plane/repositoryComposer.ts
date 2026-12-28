import { AI_SESSION_MAX_MESSAGE_ATTACHMENTS } from "@task-handoff/protocol/ai-sessions";
import { appendRepositoryPath, canAttachRuntimeFile, isAbsoluteRuntimePath, runtimeFileAttachment } from "@task-handoff/control-plane-client";
import { nextTick, onScopeDispose, shallowRef, watch, type InjectionKey, type Ref } from "vue";
import type { AiSessionComposerAttachment } from "../../components/ai-session/AiSessionComposer.vue";
import type { FloatingPanelMode } from "./floatingPanelMotion";
import { createBrowserUuid } from "../../lib/random-id.ts";
export { canAttachRuntimeFile };

type ComposerTarget = { instanceId: string; sessionId: string };
type ComposerInput = ComposerTarget & { path: string; attachment?: AiSessionComposerAttachment };
type ComposerRequest = ComposerInput & { surface: "panel" | "floating"; finish: (error?: string) => void };
type ComposerReceiver = {
  target: () => (ComposerTarget & { cwd?: string }) | undefined;
  busy: () => boolean;
  text: Ref<string>;
  attachments: Ref<AiSessionComposerAttachment[]>;
  attachmentsReady: () => Promise<void>;
} & (
  | { surface: "panel"; composer: Ref<{ focus(): void } | undefined> }
  | { surface: "floating"; composer: Ref<{ focusComposer(): void } | undefined>; mode: Ref<FloatingPanelMode> }
);
export const repositoryComposerKey: InjectionKey<ReturnType<typeof createRepositoryComposer>> = Symbol("repositoryComposer");

function matchesTarget(input: ComposerTarget, target?: ComposerTarget) {
  return input.instanceId === target?.instanceId && input.sessionId === target.sessionId;
}

export function createRepositoryComposer(
  findSession: (target: ComposerTarget) => { cwd?: string } | undefined,
  selectSession: (instanceId: string, sessionId: string) => Promise<void>,
  floatingSession?: Readonly<Ref<ComposerTarget | undefined>>,
) {
  const pending = shallowRef<ComposerRequest>();
  const unavailable = "sessions.composer.aiSessionUnavailable";
  let selecting = false;
  onScopeDispose(() => pending.value?.finish(unavailable));
  if (floatingSession) watch(floatingSession, (target) => {
    const input = pending.value;
    if (input?.surface === "floating" && !matchesTarget(input, target)) input.finish(unavailable);
  });

  async function deliver(input: ComposerInput): Promise<string | undefined> {
    if (selecting || pending.value) return "repository.fileManager.composerBusy";
    const session = findSession(input);
    if (!session || !isAbsoluteRuntimePath(input.path)) return unavailable;
    if (input.attachment && !canAttachRuntimeFile(session.cwd, input.path)) return "repository.fileManager.outsideWorkspace";
    const floating = floatingSession?.value;
    if (floating && !matchesTarget(input, floating)) return unavailable;
    if (!floating) {
      selecting = true;
      try {
        await selectSession(input.instanceId, input.sessionId);
        await nextTick();
      } finally {
        selecting = false;
      }
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(unavailable), 5000);
      function finish(error?: string) {
        clearTimeout(timer);
        if (pending.value?.finish === finish) pending.value = undefined;
        resolve(error);
      }
      pending.value = { ...input, surface: floating ? "floating" : "panel", finish };
    });
  }

  function receive(receiver: ComposerReceiver) {
    watch([pending, () => receiver.composer.value, receiver.target], async ([input, composer, target], _previous, onCleanup) => {
      if (!input || input.surface !== receiver.surface || !composer || !target || !matchesTarget(input, target)) return;
      let cancelled = false;
      onCleanup(() => { cancelled = true; });
      await receiver.attachmentsReady();
      const current = receiver.target();
      if (cancelled || pending.value !== input || receiver.composer.value !== composer || !current || !matchesTarget(input, current)) return;
      const result = appendRepositoryInput(input, {
        ...current, busy: receiver.busy(), text: receiver.text.value, attachments: receiver.attachments.value,
      });
      if (result.attachments) receiver.attachments.value = result.attachments;
      if (result.text !== undefined) receiver.text.value = result.text;
      input.finish(result.error);
      if (result.error) return;
      if (receiver.surface === "floating" && receiver.mode.value === "minimized") receiver.mode.value = "composer";
      await nextTick();
      if (receiver.composer.value !== composer || !matchesTarget(input, receiver.target())) return;
      if (receiver.surface === "floating") receiver.composer.value.focusComposer();
      else receiver.composer.value.focus();
    }, { immediate: true, flush: "post" });
  }
  return { pending, deliver, findSession, receive };
}

export function runtimeAttachment(file: { path: string; name: string; size?: number }, previewUrl?: string): AiSessionComposerAttachment | undefined {
  const attachment = runtimeFileAttachment(file, `local_${createBrowserUuid()}`);
  return attachment?.kind === "image" && previewUrl ? { ...attachment, previewUrl } : attachment;
}

export function appendRepositoryInput(input: ComposerInput, current: ComposerTarget & {
  cwd?: string; busy: boolean; text: string; attachments: AiSessionComposerAttachment[];
}) {
  if (!matchesTarget(input, current)) return { error: "sessions.composer.aiSessionUnavailable" };
  if (current.busy) return { error: "repository.fileManager.composerBusy" };
  if (!input.attachment) return { text: appendRepositoryPath(current.text, input.path) };
  const source = input.attachment.source;
  if (source.type !== "runtime-path" || source.path !== input.path || !canAttachRuntimeFile(current.cwd, input.path)) return { error: "repository.fileManager.outsideWorkspace" };
  if (current.attachments.some((item) => item.source.type === "runtime-path" && item.source.path === input.path)) return { error: "repository.fileManager.alreadyAttached" };
  if (current.attachments.length >= AI_SESSION_MAX_MESSAGE_ATTACHMENTS) return { error: "sessions.composer.tooManyAttachments" };
  return { attachments: [...current.attachments, input.attachment] };
}
