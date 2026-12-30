import type { ComposerReference, InstanceMentionSource } from "@task-handoff/control-plane-client";
import {
  parseAiSessionBrowserTargetMentionPath,
  parseAiSessionInstanceMentionPath,
  parseAiSessionResourceMentionPath,
} from "@task-handoff/protocol/ai-sessions";
import { aiSessionStatusKeys, runtimeTypeKeys, type Translate } from "../../i18n/status.ts";
import type { AiSessionMentionPreview } from "./mentions.ts";
import { instanceMentionStatus } from "./resourceMentionNavigation.ts";

export function mentionDisplayName(reference: ComposerReference, translate: Translate) {
  const { kind, name, path } = reference;
  if (kind === "file" || kind === "directory" || kind === "skill" || kind === "th-mini-app") return name;
  const target = kind === "instance"
    ? { resourceId: parseAiSessionInstanceMentionPath(path) }
    : kind === "browser-tab"
    ? parseAiSessionBrowserTargetMentionPath(path)
    : kind === "terminal" || kind === "ai-session"
    ? parseAiSessionResourceMentionPath(kind, path)
    : { resourceId: path.slice(`${kind}://`.length) };
  return name === path || name === target?.resourceId || (target && "instanceId" in target && name === target.instanceId)
    ? translate("sessions.composer.unnamedMention")
    : name;
}

export function mentionTooltipDetail(
  reference: ComposerReference,
  preview: AiSessionMentionPreview | undefined,
  instance: InstanceMentionSource | undefined,
  translate: Translate,
) {
  switch (reference.kind) {
    case "th-mini-app": return reference.path;
    case "file":
    case "directory":
      return reference.path !== reference.name ? reference.path : undefined;
    case "instance": {
      if (!instance) return;
      const nodeName = instance.node?.name;
      const runtimeKey = runtimeTypeKeys[instance.runtime?.type ?? ""];
      return [instanceMentionStatus(instance, translate), nodeName !== instance.nodeId && nodeName, runtimeKey && translate(runtimeKey)]
        .filter(Boolean).join(" · ");
    }
    case "ai-session":
    case "terminal": {
      const statusKey = preview && aiSessionStatusKeys[preview.status];
      return statusKey ? translate(statusKey) : undefined;
    }
    case "browser-tab": {
      const host = preview?.url && URL.parse(preview.url)?.hostname;
      return host && host !== reference.name ? host : undefined;
    }
  }
}
