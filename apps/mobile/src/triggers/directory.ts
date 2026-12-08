import type { ControlPlaneTrigger, ControlPlaneTriggerTemplate, ControlPlaneTriggers, TriggerSourceV2 } from '@task-handoff/protocol/triggers';
import { triggerTemplateSourceAvailable } from '@task-handoff/protocol/triggers';
import { controlledInstanceTriggerCapabilities } from '@task-handoff/protocol/control-plane';

export type MobileTriggerDirectoryEntry = {
  reference: string;
  templateId?: string;
  template?: ControlPlaneTriggerTemplate;
  group?: ControlPlaneTrigger;
  configHash: string;
  name: string;
  description?: string;
  source: TriggerSourceV2;
  action: ControlPlaneTriggerTemplate['action'];
  policy: ControlPlaneTriggerTemplate['policy'];
  ownedByControlPlane: boolean;
};

/**
 * Templates are the authoritative directory. The v1 projection remains useful
 * for deployment/runtime summaries and as a fallback for older Control Planes
 * that do not expose the template endpoint yet.
 */
export function mobileTriggerDirectory(
  snapshot: ControlPlaneTriggers,
  templates: readonly ControlPlaneTriggerTemplate[] | undefined,
  templatesLoaded: boolean,
): MobileTriggerDirectoryEntry[] {
  if (!templatesLoaded) return snapshot.triggers.map((group) => entryFromGroup(group));

  const availableTemplates = templates ?? [];
  const matchedGroups = new Set<ControlPlaneTrigger>();
  const entries = availableTemplates.map((template) => {
    const group = snapshot.triggers.find((candidate) => candidate.templateId === template.templateId)
      ?? snapshot.triggers.find((candidate) => !matchedGroups.has(candidate) && !candidate.templateId && candidate.configHash === template.definitionHash);
    if (group) matchedGroups.add(group);
    return entryFromTemplate(template, group);
  });
  for (const group of snapshot.triggers) {
    if (!matchedGroups.has(group)) entries.push(entryFromGroup(group));
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}

export function mobileTriggerDirectoryEntry(
  entries: readonly MobileTriggerDirectoryEntry[],
  reference: string | undefined,
) {
  if (!reference) return undefined;
  return entries.find((entry) => entry.reference === reference)
    ?? entries.find((entry) => entry.templateId === reference || entry.configHash === reference);
}

export function mobileTriggerTemplateAvailable(capabilities: unknown, source: TriggerSourceV2) {
  const triggerCapabilities = controlledInstanceTriggerCapabilities(capabilities);
  return triggerTemplateSourceAvailable(triggerCapabilities, source);
}

function entryFromTemplate(template: ControlPlaneTriggerTemplate, group: ControlPlaneTrigger | undefined): MobileTriggerDirectoryEntry {
  return {
    reference: template.templateId,
    templateId: template.templateId,
    template,
    group,
    configHash: template.definitionHash,
    name: template.name,
    description: template.description,
    source: template.source,
    action: template.action,
    policy: template.policy,
    ownedByControlPlane: template.ownedByControlPlane,
  };
}

function entryFromGroup(group: ControlPlaneTrigger): MobileTriggerDirectoryEntry {
  return {
    reference: group.templateId || group.configHash,
    templateId: group.templateId,
    group,
    configHash: group.configHash,
    name: group.config.name,
    description: group.config.description,
    source: group.config.source,
    action: group.config.action,
    policy: group.config.policy,
    ownedByControlPlane: group.ownedByControlPlane === true,
  };
}
