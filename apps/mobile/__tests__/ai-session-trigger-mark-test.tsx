import { render, within } from '@testing-library/react-native';
import { ControlPlaneAiSessionsSchema } from '@task-handoff/control-plane-client';

import { AiSessionInbox } from '../src/ai-sessions/Inbox';
import { updateAiSessionInboxViewPreferences } from '../src/ai-sessions/inbox-view-preferences';
import { sessionTriggerPresenceKey } from '../src/triggers/presence';

const snapshot = ControlPlaneAiSessionsSchema.parse({
  updatedAt: '2026-12-10T00:00:00.000Z',
  instances: [{
    instanceId: 'instance-1',
    streamId: 'stream-1',
    aiSessions: {
      updatedAt: '2026-12-10T00:00:00.000Z',
      sessions: [{
        id: 'session-1',
        agent: 'codex',
        status: 'idle',
        phase: 'unknown',
        title: 'Triggered session',
        startedAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
        pinned: true,
        colorTags: ['red', 'green'],
        unread: true,
      }],
    },
  }],
});

beforeEach(() => {
  updateAiSessionInboxViewPreferences({ collapsedGroupKeys: [], groupBy: 'none', layout: 'cards', sortByStatus: false });
});

function inbox(activeSessionTriggerKeys?: ReadonlySet<string>) {
  return <AiSessionInbox
    activeSessionTriggerKeys={activeSessionTriggerKeys}
    state={{ controlPlaneId: 'cp-1', messages: {}, snapshot, sync: { phase: 'ready' } }}
  />;
}

test('renders the active trigger mark in session cards', async () => {
  const screen = await render(inbox(new Set([sessionTriggerPresenceKey('instance-1', 'session-1')])));

  expect(screen.getByTestId('session-trigger-mark')).toBeTruthy();
  expect(screen.getByLabelText('Has an active trigger')).toBeTruthy();
});

test('renders the active trigger mark in compact list rows', async () => {
  updateAiSessionInboxViewPreferences({ layout: 'list' });
  const screen = await render(inbox(new Set([sessionTriggerPresenceKey('instance-1', 'session-1')])));

  expect(screen.getByTestId('session-list-row')).toBeTruthy();
  expect(screen.getByTestId('session-trigger-mark')).toBeTruthy();
});

test('places compact list timestamps before the trailing marks container', async () => {
  updateAiSessionInboxViewPreferences({ layout: 'list' });
  const screen = await render(inbox(new Set([sessionTriggerPresenceKey('instance-1', 'session-1')])));

  const row = screen.getByTestId('session-list-row');
  const order = row.queryAll((node) => node.props.testID === 'session-list-time' || node.props.testID === 'session-marks')
    .map((node) => node.props.testID);
  expect(order).toEqual(['session-list-time', 'session-marks']);
  const lastChild = row.children[row.children.length - 1];
  expect(typeof lastChild === 'string' ? undefined : lastChild.props.testID).toBe('session-marks');

  const marks = within(row).getByTestId('session-marks');
  expect(within(marks).getByTestId('session-pin-mark')).toBeTruthy();
  expect(within(marks).getByTestId('session-trigger-mark')).toBeTruthy();
  expect(within(marks).getByTestId('session-color-marks')).toBeTruthy();
  expect(within(marks).getByTestId('session-unread-mark')).toBeTruthy();
});

test('does not render a trigger mark without authoritative presence', async () => {
  const screen = await render(inbox());

  expect(screen.queryByTestId('session-trigger-mark')).toBeNull();
});
