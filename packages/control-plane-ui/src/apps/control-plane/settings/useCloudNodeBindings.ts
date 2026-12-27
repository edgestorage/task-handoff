import { computed, ref } from "vue";
import { useQueries, useQueryClient } from "@tanstack/vue-query";
import { useI18n } from "vue-i18n";
import { useCloudAccountNodesQuery } from "../../../api/queries";
import { controlPlaneQueryKeys } from "../../../api/queryKeys";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import type { Node } from "../../../api/types";
import { cloudNodePublication, unconfirmedPublication } from "./cloudAccountNodeCandidates";

export type Replacement = { expectedNodeHandle: string; targetAccountId: string };
export type BindingConfirmation = { node: Node; replacement: Replacement; from: string; to: string };

export function useCloudNodeBindings(
  nodes: () => readonly Node[],
  account: () => { accountId?: string; email?: string } | undefined,
  enabled: () => boolean,
) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const confirmation = ref<BindingConfirmation>();
  const directory = useCloudAccountNodesQuery({ enabled });
  const queries = useQueries({ queries: computed(() => nodes().map((node) => ({
    queryKey: [...controlPlaneQueryKeys.cloudNodeBinding, node.id, account()?.accountId, node.status],
    queryFn: ({ signal }: { signal: AbortSignal }) => sharedControlPlaneClient.admin.cloudNodeBindingInfo(node.id, signal),
    enabled: node.status === "online", retry: false,
  }))) });
  const bindingQueries = computed(() => new Map(nodes().map((node, index) => [node.id, queries.value[index]])));
  function bindingFor(node: Node) {
    const query = bindingQueries.value.get(node.id);
    return query?.isSuccess && !query.isFetching ? query.data : undefined;
  }
  function publication(node: Node) {
    const query = bindingQueries.value.get(node.id);
    if (!enabled() || node.status !== "online") return unconfirmedPublication(false);
    if (directory.isPending.value || directory.isFetching.value || !query || query.isPending || query.isFetching) return unconfirmedPublication(true);
    const binding = bindingFor(node);
    return cloudNodePublication(node, binding && !directory.error.value ? directory.data.value : undefined, binding);
  }
  function label(node: Node) {
    const binding = bindingFor(node);
    if (!binding?.bound) return "";
    const email = binding.maskedEmail ?? t("settings.cloud.nodeEmailUnavailable");
    return t(binding.rebindRequired ? "settings.cloud.nodePreviousAccount" : "settings.cloud.nodeBoundAccount", { email });
  }
  function confirm(node: Node) {
    const binding = bindingFor(node);
    const session = account();
    if (!binding?.canReplace || !binding.nodeHandle || !session?.accountId) return;
    confirmation.value = { node, replacement: { expectedNodeHandle: binding.nodeHandle, targetAccountId: session.accountId },
      from: binding.maskedEmail ?? t("settings.cloud.nodeEmailUnavailable"),
      to: binding.targetMaskedEmail ?? t("settings.cloud.currentCloudAccount") };
  }
  const refreshBinding = (nodeId: string) => queryClient.invalidateQueries({ queryKey: [...controlPlaneQueryKeys.cloudNodeBinding, nodeId] });
  return { directory, publication, label, confirmation, confirm, refreshBinding };
}
