import { useSyncExternalStore } from 'react';
import {
  aiSessionModelSelectionAllowed, aiSessionProviderSelectionAllowed, codexMenuLimits,
  deriveAiSessionBuiltinModelGroup, deriveAiSessionModelGroups, type AiSessionCatalogModelEntity,
} from '@task-handoff/control-plane-client';
import { isAiSessionBuiltinModelSelection, type AiSessionModelSelection } from '@task-handoff/protocol/ai-sessions';
import { normalizeAiSessionSubscriptionCapabilities, supportsAiSessionBuiltinModelProvider } from '@task-handoff/protocol/ai-session-provider-capabilities';
import { directoryAiSessionProviderCapability, type ControlPlaneInstanceDirectoryEntry } from '@task-handoff/protocol/control-plane-directory';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n, type Translate } from '../i18n';
import { mobileCodexSubscription } from './codex-subscription';
import type { MobileModelGroup } from './model-selection';

const emptySubscribe = () => () => undefined;
const emptySnapshot = () => undefined;

function period(minutes: number | undefined, translate: Translate) {
  if (!minutes) return '';
  if (minutes % 1440 === 0) return translate('sessions.quotaDays', { count: minutes / 1440 });
  if (minutes % 60 === 0) return translate('sessions.quotaHours', { count: minutes / 60 });
  return translate('sessions.quotaMinutes', { count: minutes });
}

export function useSessionModelGroups(
  instance: ControlPlaneInstanceDirectoryEntry | undefined,
  agent: string | undefined,
  entities: AiSessionCatalogModelEntity[],
  mode: 'create' | 'existing' | 'resume',
  currentSelection?: AiSessionModelSelection,
) {
  const { api, coordinator } = useMobileControlPlaneRuntime();
  const { t } = useI18n();
  const provider = directoryAiSessionProviderCapability(instance?.capabilities, agent || '');
  const capability = provider?.modelSelection;
  const subscription = normalizeAiSessionSubscriptionCapabilities(provider);
  const enabled = agent === 'codex' && subscription.status && subscription.models
    && supportsAiSessionBuiltinModelProvider(provider, 'openai') && aiSessionModelSelectionAllowed(capability, mode)
    && (aiSessionProviderSelectionAllowed(capability, mode) || (currentSelection && isAiSessionBuiltinModelSelection(currentSelection)));
  const source = enabled && instance && coordinator && api
    ? mobileCodexSubscription(coordinator, api.agentSubscriptions, instance.id, subscription) : undefined;
  const view = useSyncExternalStore(source?.subscribe ?? emptySubscribe, source?.snapshot ?? emptySnapshot, emptySnapshot);
  const modelGroups: MobileModelGroup[] = instance && agent ? deriveAiSessionModelGroups({
    entities, assignment: instance.modelSelection, agent, nodeId: instance.nodeId, mode, currentSelection, capability,
  }) : [];
  const account = view?.account;
  const snapshot = account?.snapshot;
  const ready = snapshot?.state === 'authenticated' && !snapshot.loginPending && !snapshot.reloadRequired;
  const providerName = ready && snapshot.account?.email
    ? `${t('sessions.codexSubscription')} · ${snapshot.account.email}` : t('sessions.codexSubscription');
  if (ready && account?.models && agent) {
    const builtin = deriveAiSessionBuiltinModelGroup({
      agent, mode, currentSelection, capability, models: account.models,
      providerName,
    });
    if (builtin) {
      const limits = codexMenuLimits(account.usage?.windows).map(({ minutes, remaining }) =>
        `${period(minutes, t)} ${remaining}%`.trim());
      modelGroups.unshift({ ...builtin, quota: limits.length ? t('sessions.quotaRemaining', { limits: limits.join(' · ') }) : undefined });
    }
  }
  if (source && !modelGroups.some((group) => 'builtinProvider' in group)) {
    const hint = view?.loading ? t('common.loading')
      : snapshot?.reloadRequired ? t('sessions.codexReload')
        : snapshot?.loginPending ? t('sessions.codexPending')
          : snapshot?.state === 'not-authenticated' ? t('sessions.codexSignIn') : t('sessions.codexUnavailable');
    modelGroups.unshift({ builtinProvider: 'openai', providerName, models: [], hint });
  }
  return { modelGroups, builtinLoading: view?.loading ?? false };
}
