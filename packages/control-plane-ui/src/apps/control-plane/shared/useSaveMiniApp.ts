import { ref } from "vue";
import { useI18n } from "vue-i18n";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { translateApiError } from "../../../i18n/apiError";
import { showControlPlaneToast } from "../useControlPlaneToasts";

export function useSaveMiniApp() {
  const { t } = useI18n();
  const pending = ref(false);
  async function saveMiniApp(app: ThMiniAppRecord) {
    if (pending.value || !app.hasProject || app.retention !== "temporary") return;
    pending.value = true;
    try {
      await sharedControlPlaneClient.thMiniApps.lifecycle(app.instanceId, app.id, { action: "save", expectedRevision: app.revision });
      showControlPlaneToast(t("instances.settings.miniSaved"), "success");
    } catch (error) {
      showControlPlaneToast(translateApiError(error, t, t("instances.settings.thMiniAppsOperationFailed")), "error");
    } finally {
      pending.value = false;
    }
  }
  return { pending, saveMiniApp };
}
