import { ref, shallowRef } from "vue";
import { useI18n } from "vue-i18n";
import type { AiSessionForkResult, AiSessionForkWorkspace, AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import { forkAiSession } from "../../api/queries";
import { translateApiError } from "../../i18n/apiError";
import { createBrowserUuid } from "../../lib/random-id";
import { waitForAiSessionProjection } from "./ai-session-projection";
import { showControlPlaneToast, showDelayedControlPlaneLoadingToast } from "./useControlPlaneToasts";

export type AiSessionForkMode = AiSessionForkWorkspace["mode"];

export function useAiSessionFork() {
  const { t } = useI18n();
  const forkingSessionKey = ref("");
  const pendingBusyFork = shallowRef<() => Promise<void>>();
  const requestIds = new Map<string, string>();

  function isForking(instanceId: string, sessionId: string) {
    return forkingSessionKey.value === `${instanceId}:${sessionId}`;
  }

  function confirmBusyFork() {
    const perform = pendingBusyFork.value;
    pendingBusyFork.value = undefined;
    return perform?.();
  }

  function requestFork<Projection>(
    instanceId: string,
    session: AiSessionSummary,
    mode: AiSessionForkMode,
    readProjection: (result: AiSessionForkResult) => Projection | undefined,
    selectProjection: (projection: Projection) => void,
    throughTurnId?: string,
  ) {
    if (forkingSessionKey.value || pendingBusyFork.value || session.actions?.fork !== true) return;
    const perform = async () => {
      const sessionKey = `${instanceId}:${session.id}`;
      const requestKey = `${sessionKey}:${mode}:${throughTurnId || "latest"}`;
      const clientRequestId = requestIds.get(requestKey) || createBrowserUuid();
      requestIds.set(requestKey, clientRequestId);
      forkingSessionKey.value = sessionKey;
      const loadingToast = showDelayedControlPlaneLoadingToast(t("sessions.actions.forking"));
      try {
        const result = await forkAiSession(instanceId, session.id, { clientRequestId, ...(throughTurnId ? { throughTurnId } : {}), workspace: { mode } });
        const projection = await waitForAiSessionProjection(() => readProjection(result));
        if (projection === undefined) throw new Error(t("sessions.panel.forkProjectionPending"));
        selectProjection(projection);
        requestIds.delete(requestKey);
      } catch (error) {
        loadingToast.dismiss();
        showControlPlaneToast(translateApiError(error, t, t("sessions.panel.forkFailed")), "error");
      } finally {
        loadingToast.dismiss();
        forkingSessionKey.value = "";
      }
    };

    if (!throughTurnId && (session.status === "running" || session.status === "waiting")) {
      pendingBusyFork.value = perform;
      return;
    }
    return perform();
  }

  return { forkingSessionKey, isForking, pendingBusyFork, confirmBusyFork, requestFork };
}
