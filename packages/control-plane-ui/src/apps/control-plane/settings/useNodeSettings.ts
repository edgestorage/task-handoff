import { computed, onScopeDispose, reactive, ref } from "vue";
import { applyNodeUpdate, checkNodeUpdate, createNode, createNodeControlPlaneConnection, createNodeJoinInvite, createNodePairingInvite, deleteNode, deleteNodeControlPlaneConnection, deleteNodeControlPlanePairing, listNodeControlPlaneConnections, listNodeControlPlanePairings, listNodeDockerImages, listNodeUpdateJobs, syncLocalNode, updateNode } from "../../../api/queries";
import type { LocalDockerImage, Node, NodeControlPlaneConnection, NodeControlPlanePairing, NodeStatus, UpdateChannel, UpdateCheckResult, UpdateJob } from "../../../api/types";
import { isNodeConnectionEnabled } from "../nodeConnectionActions";
import { useNodeConnectionActions } from "../useNodeConnectionActions";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { useNodeRename } from "./useNodeRename";
import type { Translate } from "../../../i18n/status.ts";
import { translateApiError } from "../../../i18n/apiError.ts";
import { findTrackedTerminalNodeUpdate, isActiveNodeUpdate, isTerminalNodeUpdate, refreshNodeUpdateHttpState } from "./nodeUpdatePolling.ts";
import { proxyForceDeleteAllowed } from "./controlPlaneProxyUi.ts";
import { nodeAgentCapabilitiesFromPublicNode, supportsNodeUpdateObservation } from "@task-handoff/protocol/node-agent-capabilities";

type UseNodeSettingsInput = {
  errorText: (error: unknown) => string;
  notify?: typeof showControlPlaneToast;
  onNodeRenamed: (node: Node) => void | Promise<void>;
  onNodeUpdated: (node: Node) => void;
  refreshNodeRuntimeState: () => Promise<void>;
  refreshNodeTopology: () => Promise<void>;
  nodes: () => Node[];
  updateEventsSupported?: () => boolean;
  updateNodeAction?: typeof updateNode;
  updateChannel: () => UpdateChannel;
  translate: Translate;
};

const CONTROL_PLANE_BUILTIN_NODE_LABEL = "task-handoff.control-plane.builtin";
export function useNodeSettings({ errorText, notify = showControlPlaneToast, onNodeRenamed, onNodeUpdated, refreshNodeRuntimeState, refreshNodeTopology, nodes, updateNodeAction = updateNode, updateChannel, updateEventsSupported, translate: t }: UseNodeSettingsInput) {
  const translateError = (error: unknown) => translateApiError(error, t, errorText(error));
  const creatingNode = ref(false);
  const syncingLocalNode = ref(false);
  const deletingNodeId = ref("");
  const creatingPairingInviteNodeId = ref("");
  const creatingJoinInvite = ref(false);
  const connectingRemoteNodeId = ref("");
  const deletingRemoteKeyId = ref("");
  const deletingControlPlaneConnectionId = ref("");
  const loadingRemoteKeysNodeId = ref("");
  const loadingNodeImagesId = ref("");
  const selectedImageNodeId = ref("");
  const nodeImages = ref<LocalDockerImage[]>([]);
  const nodeImageError = ref("");
  const generatedToken = ref<{ titleKey: string; token: string; expiresAt: string }>();
  const remoteConnectResultByNodeId = reactive<Record<string, { status: string; error?: string; checkedAt: string }>>({});
  const controlPlanePairingsByNodeId = reactive<Record<string, NodeControlPlanePairing[]>>({});
  const controlPlaneConnectionsByNodeId = reactive<Record<string, NodeControlPlaneConnection[]>>({});
  const remoteKeysErrorByNodeId = reactive<Record<string, string>>({});
  const nodeStatusById = reactive<Record<string, NodeStatus>>({});
  const settingsNodeSuccess = ref("");
  const updateChecks = reactive<Record<string, UpdateCheckResult>>({});
  const updateJobs = ref<UpdateJob[]>([]);
  const checkingUpdateNodeId = ref("");
  const applyingUpdateNodeId = ref("");
  const trackedUpdateJob = ref<{
    id: string;
    nodeId: string;
    nodeName: string;
    target: "control-plane-server" | "node-agent";
  }>();
  let updateJobsRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let updateJobsLoadRevision = 0;
  const settingsNode = reactive({
    name: "",
    endpoint: "",
    joinToken: "",
  });
  const remoteConnect = reactive({
    controlPlaneUrl: "",
    joinToken: "",
    controlPlaneName: "",
  });

  const canCreateNode = computed(() => Boolean(settingsNode.endpoint.trim()));
  const canConnectRemote = computed(() => Boolean(remoteConnect.controlPlaneUrl.trim() && remoteConnect.joinToken.trim()));
  const nodeRename = useNodeRename({ errorText, nodes, notify, onNodeRenamed, translate: t, updateNode: updateNodeAction });
  const nodeConnectionActions = useNodeConnectionActions({
    confirmDisconnect: (node) => window.confirm(t("instances.nodeConnection.disconnectConfirm", { name: node.name || node.id })),
    notify,
    onNodeChecked: (status) => { nodeStatusById[status.id] = status; },
    onNodeUpdated,
    refresh: refreshNodeTopology,
    translate: t,
    translateError,
    updateNode: updateNodeAction,
  });

  function clearNodeFeedback() {
    settingsNodeSuccess.value = "";
  }

  async function createSettingsNode() {
    if (!canCreateNode.value || creatingNode.value) {
      return;
    }
    creatingNode.value = true;
    clearNodeFeedback();
    try {
      const node = await createNode({
        name: settingsNode.name.trim() || undefined,
        connectionMode: "direct-http",
        endpoint: settingsNode.endpoint.trim(),
        joinToken: settingsNode.joinToken.trim(),
      });
      settingsNodeSuccess.value = t("settings.nodeDetail.nodeCreated", { name: node.name });
      settingsNode.name = "";
      settingsNode.endpoint = "";
      settingsNode.joinToken = "";
      await refreshNodeTopology();
    } catch (error) {
      notify(translateError(error), "error");
    } finally {
      creatingNode.value = false;
    }
  }

  async function addLocalNode() {
    if (syncingLocalNode.value) {
      return;
    }
    syncingLocalNode.value = true;
    clearNodeFeedback();
    try {
      const node = await syncLocalNode();
      try {
        await refreshNodeTopology();
        notify(t("settings.nodeDetail.nodeAdded", { name: node.name }), "success");
      } catch (error) {
        notify(t("settings.nodeDetail.nodeAddedRefreshFailed", { name: node.name, error: translateError(error) }), "error");
      }
    } catch (error) {
      notify(translateError(error), "error");
    } finally {
      syncingLocalNode.value = false;
    }
  }

  async function createPairingInviteForNode(id: string) {
    if (creatingPairingInviteNodeId.value) {
      return;
    }
    creatingPairingInviteNodeId.value = id;
    try {
      const invite = await createNodePairingInvite(id);
      generatedToken.value = {
        titleKey: "settings.nodeDetail.nodeJoinToken",
        token: invite.joinToken,
        expiresAt: invite.expiresAt,
      };
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      creatingPairingInviteNodeId.value = "";
    }
  }

  async function createJoinInvite(showToken = true) {
    if (creatingJoinInvite.value) {
      return;
    }
    creatingJoinInvite.value = true;
    try {
      const invite = await createNodeJoinInvite();
      if (showToken) {
        generatedToken.value = {
          titleKey: "settings.nodeDetail.controlPlaneJoinToken",
          token: invite.joinToken,
          expiresAt: invite.expiresAt,
        };
      }
      return invite;
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      creatingJoinInvite.value = false;
    }
  }

  async function connectSelectedNodeToRemote(id: string) {
    if (!canConnectRemote.value || connectingRemoteNodeId.value) {
      return;
    }
    connectingRemoteNodeId.value = id;
    try {
      const result = await createNodeControlPlaneConnection(id, {
        controlPlaneUrl: remoteConnect.controlPlaneUrl.trim(),
        joinToken: remoteConnect.joinToken.trim(),
        ...(remoteConnect.controlPlaneName.trim() ? { controlPlaneName: remoteConnect.controlPlaneName.trim() } : {}),
        activate: true,
      });
      remoteConnectResultByNodeId[id] = {
        status: result.tunnel.status,
        checkedAt: new Date().toISOString(),
        ...(result.tunnel.error ? { error: result.tunnel.error } : {}),
      };
      remoteConnect.joinToken = "";
      await loadControlPlaneAccess(id);
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      connectingRemoteNodeId.value = "";
    }
  }

  const checkSettingsNode = (id: string) => {
    const target = nodes().find((node) => node.id === id);
    if (target) void nodeConnectionActions.checkNodeConnection(target);
  };

  const setNodeConnection = (target: Node, enabled: boolean) => {
    void nodeConnectionActions.setNodeConnection(target, enabled);
  };

  async function loadNodeImages(id: string) {
    if (loadingNodeImagesId.value) {
      return;
    }
    loadingNodeImagesId.value = id;
    selectedImageNodeId.value = id;
    nodeImageError.value = "";
    if (!isNodeConnectionEnabled(nodes().find((node) => node.id === id))) {
      nodeImages.value = [];
      loadingNodeImagesId.value = "";
      return;
    }
    try {
      nodeImages.value = await listNodeDockerImages(id);
    } catch (error) {
      nodeImages.value = [];
      nodeImageError.value = translateError(error);
    } finally {
      loadingNodeImagesId.value = "";
    }
  }

  async function loadControlPlaneAccess(id: string) {
    if (!id || loadingRemoteKeysNodeId.value) {
      return;
    }
    if (!isNodeConnectionEnabled(nodes().find((node) => node.id === id))) {
      controlPlanePairingsByNodeId[id] = [];
      controlPlaneConnectionsByNodeId[id] = [];
      remoteKeysErrorByNodeId[id] = "";
      return;
    }
    loadingRemoteKeysNodeId.value = id;
    remoteKeysErrorByNodeId[id] = "";
    try {
      const [pairings, connections] = await Promise.all([
        listNodeControlPlanePairings(id),
        listNodeControlPlaneConnections(id),
      ]);
      controlPlanePairingsByNodeId[id] = pairings;
      controlPlaneConnectionsByNodeId[id] = connections;
    } catch (error) {
      controlPlanePairingsByNodeId[id] = [];
      controlPlaneConnectionsByNodeId[id] = [];
      remoteKeysErrorByNodeId[id] = translateError(error);
    } finally {
      loadingRemoteKeysNodeId.value = "";
    }
  }

  async function checkManagedUpdate(nodeId: string) {
    if (!isNodeConnectionEnabled(nodes().find((node) => node.id === nodeId))) return;
    checkingUpdateNodeId.value = nodeId;
    try {
      updateChecks[nodeId] = await checkNodeUpdate(nodeId, updateChannel());
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      checkingUpdateNodeId.value = "";
    }
  }

  async function applyManagedUpdate(nodeId: string, checkOverride?: UpdateCheckResult) {
    if (!isNodeConnectionEnabled(nodes().find((candidate) => candidate.id === nodeId))) return;
    const check = checkOverride || updateChecks[nodeId];
    if (!check?.supported || !check.updateAvailable || !check.preflightToken || applyingUpdateNodeId.value) return;
    const node = nodes().find((candidate) => candidate.id === nodeId);
    const target = node?.labels[CONTROL_PLANE_BUILTIN_NODE_LABEL] === "true" ? "control-plane-server" : "node-agent";
    const nodeName = node?.name || nodeId;
    if (!window.confirm(t(target === "control-plane-server"
      ? "settings.nodeDetail.updateServerConfirm"
      : "settings.nodeDetail.updateNodeAgentConfirm", {
      name: nodeName,
      current: check.currentVersion || t("settings.nodeDetail.unknown"),
      available: check.availableVersion,
      restarting: check.impact.restartInstanceCount,
      active: check.impact.activeInstanceCount,
      stopped: check.impact.stoppedInstanceCount,
    }))) return;
    applyingUpdateNodeId.value = nodeId;
    try {
      const job = await applyNodeUpdate(nodeId, {
        channel: check.channel,
        targetVersion: check.availableVersion,
        preflightToken: check.preflightToken,
      });
      trackedUpdateJob.value = { id: job.id, nodeId, nodeName, target };
      notify(t(target === "control-plane-server"
        ? "settings.nodeDetail.updateServerQueued"
        : "settings.nodeDetail.updateNodeAgentQueued", { name: nodeName }), "success");
      await loadManagedUpdateJobs(nodeId, true);
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      applyingUpdateNodeId.value = "";
    }
  }

  function scheduleManagedUpdateJobsRefresh(nodeId: string) {
    if (updateJobsRefreshTimer) clearTimeout(updateJobsRefreshTimer);
    const active = Boolean(trackedUpdateJob.value) || updateJobs.value.some((job) => isActiveNodeUpdate(job.status));
    if (!active) return;
    const refreshNodeId = trackedUpdateJob.value?.nodeId || nodeId;
    if (usesUpdateEvents(refreshNodeId)) return;
    updateJobsRefreshTimer = setTimeout(() => void loadManagedUpdateJobs(refreshNodeId, true), 2_000);
  }

  function usesUpdateEvents(nodeId: string) {
    const node = nodes().find((candidate) => candidate.id === nodeId);
    return updateEventsSupported?.() === true && supportsNodeUpdateObservation(nodeAgentCapabilitiesFromPublicNode(node?.capabilities));
  }

  function refreshManagedUpdateJobsFromEvent(changedNodeId?: string, visibleNodeId?: string) {
    const nodeId = trackedUpdateJob.value?.nodeId || visibleNodeId;
    if (nodeId && (!changedNodeId || changedNodeId === nodeId) && usesUpdateEvents(nodeId)) void loadManagedUpdateJobs(nodeId, true);
  }

  function notifyTrackedUpdateOutcome(jobs: UpdateJob[]) {
    const tracked = trackedUpdateJob.value;
    const job = findTrackedTerminalNodeUpdate(tracked?.id, jobs);
    if (!tracked || !job) return;
    trackedUpdateJob.value = undefined;

    if (job.status === "failed") {
      notify(t(tracked.target === "control-plane-server"
        ? "settings.nodeDetail.updateServerFailed"
        : "settings.nodeDetail.updateNodeAgentFailed", {
        name: tracked.nodeName,
        version: job.toVersion,
        error: job.error?.message || t("settings.nodeDetail.unknown"),
      }), "error");
      return;
    }

    if (tracked.target === "node-agent") {
      notify(t(job.status === "degraded"
        ? "settings.nodeDetail.updateNodeAgentDegraded"
        : "settings.nodeDetail.updateNodeAgentSucceeded", {
        name: tracked.nodeName,
        version: job.toVersion,
      }), job.status === "degraded" ? "info" : "success");
      return;
    }

    notify(t(job.status === "degraded"
      ? "settings.nodeDetail.updateServerDegraded"
      : "settings.nodeDetail.updateServerSucceeded", { version: job.toVersion }),
    job.status === "degraded" ? "info" : "success", {
      duration: Infinity,
      action: {
        label: t("settings.nodeDetail.refreshPage"),
        onClick: () => window.location.reload(),
      },
    });
  }

  async function loadManagedUpdateJobs(nodeId: string, silent = false) {
    const revision = ++updateJobsLoadRevision;
    if (updateJobsRefreshTimer) clearTimeout(updateJobsRefreshTimer);
    updateJobsRefreshTimer = undefined;
    if (!isNodeConnectionEnabled(nodes().find((node) => node.id === nodeId))) {
      updateJobs.value = [];
      return;
    }
    try {
      const jobs = await listNodeUpdateJobs(nodeId);
      if (revision !== updateJobsLoadRevision) return;
      updateJobs.value = jobs;
      notifyTrackedUpdateOutcome(jobs);
      const latest = jobs[0];
      if (isTerminalNodeUpdate(latest?.status)) delete updateChecks[nodeId];
      await refreshNodeUpdateHttpState({
        status: latest?.status,
        refreshRuntimeState: refreshNodeRuntimeState,
        refreshTopology: refreshNodeTopology,
      });
    } catch (error) {
      if (!silent) showControlPlaneToast(translateError(error), "error");
    } finally {
      if (revision === updateJobsLoadRevision) scheduleManagedUpdateJobsRefresh(nodeId);
    }
  }

  onScopeDispose(() => {
    if (updateJobsRefreshTimer) clearTimeout(updateJobsRefreshTimer);
  });

  async function removeRemoteKey(nodeId: string, keyId: string) {
    if (!nodeId || !keyId || deletingRemoteKeyId.value) {
      return;
    }
    deletingRemoteKeyId.value = keyId;
    try {
      await deleteNodeControlPlanePairing(nodeId, keyId);
      await loadControlPlaneAccess(nodeId);
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      deletingRemoteKeyId.value = "";
    }
  }

  async function removeControlPlaneConnection(nodeId: string, connectionId: string) {
    if (!nodeId || !connectionId || deletingControlPlaneConnectionId.value) return;
    deletingControlPlaneConnectionId.value = connectionId;
    try {
      await deleteNodeControlPlaneConnection(nodeId, connectionId);
      await loadControlPlaneAccess(nodeId);
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      deletingControlPlaneConnectionId.value = "";
    }
  }

  function nodeNameById(nodeId: string) {
    return nodes().find((node) => node.id === nodeId)?.name || nodeId;
  }

  async function removeNode(target: Node) {
    if (target.labels[CONTROL_PLANE_BUILTIN_NODE_LABEL] === "true" || deletingNodeId.value) {
      return;
    }
    if (!window.confirm(t("settings.nodeDetail.deleteConfirm", { name: target.name }))) {
      return;
    }
    deletingNodeId.value = target.id;
    try {
      try {
        await deleteNode(target.id);
      } catch (error) {
        if (!proxyForceDeleteAllowed(target, error)
          || !window.confirm(t("settings.controlPlaneProxy.forceDeleteConfirm", { name: target.name }))) throw error;
        await deleteNode(target.id, true);
      }
      await refreshNodeTopology();
    } catch (error) {
      showControlPlaneToast(translateError(error), "error");
    } finally {
      deletingNodeId.value = "";
    }
  }

  return {
    ...nodeRename,
    addLocalNode,
    applyManagedUpdate,
    applyingUpdateNodeId,
    canConnectRemote,
    canCreateNode,
    checkSettingsNode,
    checkManagedUpdate,
    checkingUpdateNodeId,
    clearNodeFeedback,
    connectSelectedNodeToRemote,
    connectingRemoteNodeId,
    createJoinInvite,
    createPairingInviteForNode,
    createSettingsNode,
    generatedToken,
    creatingJoinInvite,
    creatingPairingInviteNodeId,
    creatingNode,
    deletingNodeId,
    deletingRemoteKeyId,
    deletingControlPlaneConnectionId,
    loadControlPlaneAccess,
    loadManagedUpdateJobs,
    refreshManagedUpdateJobsFromEvent,
    loadNodeImages,
    loadingRemoteKeysNodeId,
    loadingNodeImagesId,
    removeNode,
    removeRemoteKey,
    removeControlPlaneConnection,
    nodeImageError,
    nodeImages,
    nodeStatusById,
    nodeNameById,
    selectedImageNodeId,
    remoteConnectResultByNodeId,
    controlPlanePairingsByNodeId,
    controlPlaneConnectionsByNodeId,
    remoteKeysErrorByNodeId,
    remoteConnect,
    nodeConnectionAction: nodeConnectionActions.actionFor,
    setNodeConnection,
    settingsNode,
    settingsNodeSuccess,
    syncingLocalNode,
    updateChecks,
    updateJobs,
  };
}
