import { AI_SESSION_MAX_MESSAGE_ATTACHMENTS, AiSessionMessageAttachmentRefSchema, isAiSessionInlineImageMime } from "@task-handoff/protocol/ai-sessions";
import { nextTick, onScopeDispose, shallowRef, type InjectionKey } from "vue";
import type { AiSessionComposerAttachment } from "../../components/ai-session/AiSessionComposer.vue";
import { createBrowserUuid } from "../../lib/random-id.ts";
import { isAbsoluteRuntimePath, runtimePathWithin } from "./instance-detail/runtimeFilePath.ts";

type ComposerTarget = { instanceId: string; sessionId: string };
type ComposerInput = ComposerTarget & { path: string; attachment?: AiSessionComposerAttachment };
type ComposerRequest = ComposerInput & { finish: (error?: string) => void };
export const repositoryComposerKey: InjectionKey<ReturnType<typeof createRepositoryComposer>> = Symbol("repositoryComposer");

export function createRepositoryComposer(
  findSession: (target: ComposerTarget) => { cwd?: string } | undefined,
  selectSession: (instanceId: string, sessionId: string) => Promise<void>,
) {
  const pending = shallowRef<ComposerRequest>();
  const unavailable = "sessions.composer.aiSessionUnavailable";
  let selecting = false;
  onScopeDispose(() => pending.value?.finish(unavailable));

  async function deliver(input: ComposerInput): Promise<string | undefined> {
    if (selecting || pending.value) return "repository.fileManager.composerBusy";
    const session = findSession(input);
    if (!session || !isAbsoluteRuntimePath(input.path)) return unavailable;
    if (input.attachment && !canAttachRuntimeFile(session.cwd, input.path)) return "repository.fileManager.outsideWorkspace";
    selecting = true;
    try {
      await selectSession(input.instanceId, input.sessionId);
      await nextTick();
    } finally {
      selecting = false;
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(unavailable), 5000);
      function finish(error?: string) {
        clearTimeout(timer);
        if (pending.value?.finish === finish) pending.value = undefined;
        resolve(error);
      }
      pending.value = { ...input, finish };
    });
  }
  return { pending, deliver, findSession };
}

export function canAttachRuntimeFile(cwd: string | undefined, path: string) {
  return !!cwd && isAbsoluteRuntimePath(path) && runtimePathWithin(cwd, path)
    && !path.split(/[\\/]/).includes("..") && path.trim() === path;
}

export function runtimeAttachment(file: { path: string; name: string; size?: number }, previewUrl?: string): AiSessionComposerAttachment | undefined {
  if (!file.size) return;
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const imageMime = `image/${extension === "jpg" ? "jpeg" : extension}`;
  const image = isAiSessionInlineImageMime(imageMime);
  const attachment: AiSessionComposerAttachment = {
    id: `local_${createBrowserUuid()}`,
    kind: image ? "image" : "file", name: file.name, size: file.size,
    mime: image ? imageMime : "application/octet-stream",
    source: { type: "runtime-path", path: file.path },
    ...(image && previewUrl ? { previewUrl } : {}),
  };
  return AiSessionMessageAttachmentRefSchema.safeParse(attachment).success ? attachment : undefined;
}

export function appendRepositoryInput(input: ComposerInput, current: ComposerTarget & {
  cwd?: string; busy: boolean; text: string; attachments: AiSessionComposerAttachment[];
}) {
  if (input.instanceId !== current.instanceId || input.sessionId !== current.sessionId) return { error: "sessions.composer.aiSessionUnavailable" };
  if (current.busy) return { error: "repository.fileManager.composerBusy" };
  if (!input.attachment) return { text: `${current.text}${current.text && !current.text.endsWith("\n") ? "\n" : ""}${input.path}` };
  const source = input.attachment.source;
  if (source.type !== "runtime-path" || source.path !== input.path || !canAttachRuntimeFile(current.cwd, input.path)) return { error: "repository.fileManager.outsideWorkspace" };
  if (current.attachments.some((item) => item.source.type === "runtime-path" && item.source.path === input.path)) return { error: "repository.fileManager.alreadyAttached" };
  if (current.attachments.length >= AI_SESSION_MAX_MESSAGE_ATTACHMENTS) return { error: "sessions.composer.tooManyAttachments" };
  return { attachments: [...current.attachments, input.attachment] };
}
