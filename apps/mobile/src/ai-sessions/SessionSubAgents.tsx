import { Network } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';

import { aiSessionSubAgentLabel, aiSessionSubAgentSummary, type ControlPlaneAiSessionSummary } from '@task-handoff/control-plane-client';

import { mobileWebMetric, mobileWebType } from '../components/mobile-web-typography';
import { useMobileTheme } from '../components/theme';
import { useI18n, type Translate } from '../i18n';
import { SessionEndInlineList } from './SessionEndInlineList';
import { useSessionSubAgentDisclosure } from './session-sub-agent-preferences';

type SubAgent = ControlPlaneAiSessionSummary['subAgents'][number];

export function SessionSubAgents({ agents, instanceId, locale, sessionId }: {
  agents: ControlPlaneAiSessionSummary['subAgents'];
  instanceId: string;
  locale: string;
  sessionId: string;
}) {
  if (!agents.length) return null;
  return <SessionSubAgentsContent agents={agents} instanceId={instanceId} locale={locale} sessionId={sessionId} />;
}

function SessionSubAgentsContent({ agents, instanceId, locale, sessionId }: {
  agents: ControlPlaneAiSessionSummary['subAgents'];
  instanceId: string;
  locale: string;
  sessionId: string;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [persistedExpanded, setPersistedExpanded] = useSessionSubAgentDisclosure(instanceId, sessionId);
  const expanded = persistedExpanded ?? true;
  const summary = aiSessionSubAgentSummary(agents, t('sessions.subAgents.running'), t('sessions.subAgents.pending'));

  return <SessionEndInlineList
    expanded={expanded}
    icon={<Network color={colors.primary} size={mobileWebMetric(14)} />}
    onToggle={() => setPersistedExpanded(!expanded)}
    summary={summary}
    testID="session-sub-agents"
    title={t('sessions.subAgents.label')}
  >
    {agents.map((agent) => <View
      key={agent.threadId}
      style={[styles.row, { borderTopColor: colors.workbenchCardBorder }]}
      testID={`session-sub-agent-${agent.threadId}`}
    >
      <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{aiSessionSubAgentLabel(agent)}</Text>
      <View style={styles.metaRow}>
        <Text style={[styles.meta, { color: agent.status === 'running' ? colors.primary : colors.textMuted }]}>
          {agent.status === 'running' ? t('sessions.subAgents.running') : t('sessions.subAgents.pending')}
        </Text>
        {agent.activity ? <Text style={[styles.meta, { color: colors.textMuted }]}>{activityLabel(agent.activity, t)}</Text> : null}
        {agent.updatedAt ? <Text style={[styles.meta, { color: colors.textMuted }]}>{formatUpdatedAt(agent.updatedAt, locale)}</Text> : null}
      </View>
      {agent.message ? <Text style={[styles.message, { color: colors.text }]}>{agent.message}</Text> : null}
    </View>)}
  </SessionEndInlineList>;
}

function activityLabel(activity: NonNullable<SubAgent['activity']>, t: Translate) {
  switch (activity) {
    case 'started': return t('sessions.subAgents.started');
    case 'interacted': return t('sessions.subAgents.interacted');
    case 'interrupted': return t('sessions.subAgents.interrupted');
  }
}

function formatUpdatedAt(value: string, locale: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}

const styles = StyleSheet.create({
  row: { borderTopWidth: StyleSheet.hairlineWidth, gap: mobileWebMetric(1), minWidth: 0, paddingVertical: mobileWebMetric(8) },
  name: { fontSize: mobileWebType.meta, fontWeight: '500', lineHeight: mobileWebType.metaLine },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: mobileWebMetric(2), minWidth: 0 },
  meta: { fontSize: mobileWebType.small, fontWeight: '400', lineHeight: mobileWebType.smallLine },
  message: { fontSize: mobileWebType.small, lineHeight: mobileWebType.smallLine, marginTop: mobileWebMetric(3) },
});
