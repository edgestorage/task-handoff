import { useState } from 'react';
import { Alert } from 'react-native';
import type { ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';

export function useSaveThMiniApp(instanceId: string, refresh: () => Promise<void>) {
  const { api } = useMobileControlPlaneRuntime();
  const { t } = useI18n();
  const [savingId, setSavingId] = useState<string>();
  async function save(app: ThMiniAppRecord) {
    if (!api || savingId || !app.hasProject || app.retention !== 'temporary' || app.status !== 'active' || app.instanceId !== instanceId) return;
    setSavingId(app.id);
    try {
      await api.thMiniApps.lifecycle(instanceId, app.id, { action: 'save', expectedRevision: app.revision });
      await refresh();
    } catch (error) {
      Alert.alert(t('thMiniApps.saveFailed'), error instanceof Error ? error.message : String(error));
    } finally {
      setSavingId(undefined);
    }
  }
  return { save, savingId, disabled: !api || Boolean(savingId) };
}
