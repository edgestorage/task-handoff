import { AiSessionMessageAttachmentRefSchema, isAiSessionInlineImageMime } from "@task-handoff/protocol/ai-sessions";
import { isAbsoluteRuntimePath, runtimePathWithin } from "./runtime-file-location.ts";

export function appendRepositoryPath(text: string, path: string) {
  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${path}`;
}

export function canAttachRuntimeFile(cwd: string | undefined, path: string) {
  return !!cwd && isAbsoluteRuntimePath(path) && runtimePathWithin(cwd, path)
    && !path.split(/[\\/]/).includes("..") && path.trim() === path;
}

export function runtimeFileAttachment(file: { path: string; name: string; size?: number }, id: string) {
  if (!file.size) return;
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const imageMime = `image/${extension === "jpg" ? "jpeg" : extension}`;
  const image = isAiSessionInlineImageMime(imageMime);
  const attachment = {
    id, kind: image ? "image" as const : "file" as const, name: file.name, size: file.size,
    mime: image ? imageMime : "application/octet-stream",
    source: { type: "runtime-path" as const, path: file.path },
  };
  return AiSessionMessageAttachmentRefSchema.safeParse(attachment).success ? attachment : undefined;
}
