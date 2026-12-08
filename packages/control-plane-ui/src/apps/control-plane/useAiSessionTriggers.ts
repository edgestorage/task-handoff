import { computed, ref } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { bindAiSessionTrigger, unbindAiSessionTrigger, useControlPlaneTriggerTemplatesQuery } from "../../api/queries";
import { controlPlaneQueryKeys } from "../../api/queryKeys.ts";
import { sharedControlPlaneClient } from "../../api/sharedClient.ts";
import type { AiSessionSummary, InstanceWithAiSessions } from "../../api/types";
import { controlledInstanceTriggerCapabilities } from "@task-handoff/protocol/control-plane";
import { triggerTemplateSourceAvailable } from "@task-handoff/protocol/triggers";
import type { ControlPlaneTriggerTemplate } from "../../api/types";
import { isAiSessionTriggerDeployment, removeInstanceTriggerBinding, upsertInstanceTriggerBinding } from "./instanceTriggerCache.ts";

type AiSessionTriggerTarget = {
  instance: InstanceWithAiSessions;
  session: AiSessionSummary;
};

export function useAiSessionTriggers() {
  const queryClient = useQueryClient();
  const triggerBusyKey = ref("");
  const templates = useControlPlaneTriggerTemplatesQuery();
  const triggerTemplates = computed(() => templates.data.value?.templates || []);

  function boundTriggers(target: AiSessionTriggerTarget) {
    return (target.instance.triggers?.configs || []).flatMap((entry) => entry.deployments.filter((deployment) => isAiSessionTriggerDeployment(deployment, target.session.id)));
  }

  function isTriggerBound(target: AiSessionTriggerTarget, configHash: string) {
    return boundTriggers(target).some((deployment) => deployment.configHash === configHash);
  }

  function boundDeployments(target: AiSessionTriggerTarget, configHash: string) {
    return boundTriggers(target).filter((deployment) => deployment.configHash === configHash);
  }

  function triggerActionKey(target: AiSessionTriggerTarget, configHash: string) {
    return `${target.instance.id}:${target.session.id}:${configHash}`;
  }

  function triggerTemplatesFor(instance: Pick<InstanceWithAiSessions, "capabilities">) {
    return triggerTemplates.value.filter((template) => triggerTemplateAvailable(instance, template));
  }

  function triggerCapabilitiesFor(instance: Pick<InstanceWithAiSessions, "capabilities">) {
    return controlledInstanceTriggerCapabilities(instance.capabilities);
  }

  async function toggleTrigger(target: AiSessionTriggerTarget, configHash: string) {
    const key = triggerActionKey(target, configHash);
    if (triggerBusyKey.value) return;
    triggerBusyKey.value = key;
    try {
      const deployments = boundDeployments(target, configHash);
      if (deployments.length) {
        for (const deployment of deployments) {
          if (deployment.deploymentId) {
            await sharedControlPlaneClient.triggers.removeSessionTrigger(target.instance.id, target.session.id, deployment.deploymentId);
          } else {
            await unbindAiSessionTrigger(target.instance.id, target.session.id, configHash);
          }
        }
        removeInstanceTriggerBinding(queryClient, target.instance.id, target.session.id, configHash);
      } else {
        const template = triggerTemplates.value.find((entry) => entry.definitionHash === configHash);
        if (template?.templateId) {
          await sharedControlPlaneClient.triggers.applySessionTriggerTemplate(target.instance.id, target.session.id, {
            templateId: template.templateId,
            target: { type: "ai-session", aiSessionId: target.session.id },
          });
        } else {
          const created = await bindAiSessionTrigger(target.instance.id, target.session.id, configHash);
          upsertInstanceTriggerBinding(queryClient, target.instance.id, created);
        }
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["control-plane-triggers"] }),
        queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
      ]);
    } finally {
      triggerBusyKey.value = "";
    }
  }

  return {
    boundTriggers,
    isTriggerBound,
    toggleTrigger,
    triggerActionKey,
    triggerBusyKey,
    triggerCapabilitiesFor,
    triggerTemplatesFor,
    triggerTemplates,
  };
}

export function triggerTemplateAvailable(instance: Pick<InstanceWithAiSessions, "capabilities">, template: ControlPlaneTriggerTemplate) {
  const capabilities = controlledInstanceTriggerCapabilities(instance.capabilities);
  return triggerTemplateSourceAvailable(capabilities, template.source);
}
