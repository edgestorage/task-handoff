import { act, render, waitFor } from '@testing-library/react-native';

import HistoryDetailRoute from '../app/history/[instanceId]/[historyId]';

const mockHistoryDetail = jest.fn();

jest.mock('expo-router', () => ({
  router: { replace: jest.fn() },
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ historyId: 'history-1', instanceId: 'instance-1' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 12, left: 0, right: 0, top: 0 }),
}));
jest.mock('../src/components/Screen', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Screen: ({ children }: { children: React.ReactNode }) => React.createElement(View, null, children) };
});
jest.mock('../src/components/SafeMarkdown', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeMarkdown: ({ children }: { children: string }) => React.createElement(Text, null, children) };
});
jest.mock('../src/components/Icon', () => ({ Icon: () => null }));
jest.mock('../src/components/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('../src/components/MobileToast', () => ({ useMobileToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/components/theme', () => ({
  useMobileTheme: () => ({ colors: {
    background: '#ffffff', border: '#dddddd', error: '#ff0000', errorSoft: '#ffeeee', primary: '#0066ff',
    primarySoft: '#e6f0ff', surface: '#ffffff', text: '#000000', textMuted: '#666666', workbenchSelectionBackground: '#eef4ff',
  } }),
}));
jest.mock('../src/i18n', () => ({ useI18n: () => ({ locale: 'en-US', t: (key: string) => key }) }));
jest.mock('../src/components/adaptive-layout', () => ({ useAdaptiveContentLayout: () => ({ contentInsets: { left: 0, right: 0 } }) }));
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: () => ({ controlPlaneId: 'cp-1', state: { instances: [] } }) }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({ useMobileControlPlaneRuntime: () => ({ controlPlaneId: 'cp-1' }) }));
jest.mock('../src/control-plane/runtime', () => ({
  mobileProfileStore: { active: jest.fn().mockResolvedValue({ id: 'profile-1' }) },
  mobileSecureStore: {},
}));
jest.mock('../src/control-plane/client', () => ({
  createMobileControlPlaneClient: () => ({
    api: {
      aiSessions: { historyDetail: mockHistoryDetail, resume: jest.fn() },
      resources: { models: jest.fn().mockResolvedValue({ models: [] }) },
    },
  }),
}));
jest.mock('../src/ai-sessions/NativeSessionControls', () => ({ NativePrimaryButton: () => null }));
jest.mock('../src/ai-sessions/SessionComposerMenus', () => ({
  ModelSettingsMenu: ({ children }: { children: (onPress?: () => void) => React.ReactNode }) => children(undefined),
}));
jest.mock('../src/ai-sessions/SessionUserMessageContent', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SessionUserMessageContent: ({ text }: { text: string }) => React.createElement(Text, null, text) };
});

test('history turn layout captures the event data before React defers the state update', async () => {
  mockHistoryDetail.mockResolvedValue({
    item: {
      agent: 'codex',
      archivedAt: '2026-12-17T00:00:00.000Z',
      creationSource: 'app-session',
      cwd: '/workspace',
      id: 'history-1',
      lastActiveAt: '2026-12-17T00:00:00.000Z',
      providerSessionId: 'provider-session-1',
      title: 'Archived session',
    },
    turns: [
      { id: 'turn-1', lastMessage: 'First response', userPrompt: 'First prompt' },
      { id: 'turn-2', lastMessage: 'Second response', userPrompt: 'Second prompt' },
    ],
  });

  const screen = await render(<HistoryDetailRoute />);
  await waitFor(() => expect(screen.getByText('Second response')).toBeTruthy());

  const firstEvent = { nativeEvent: { layout: { height: 80, width: 320, x: 0, y: 10 } } };
  const secondEvent = { nativeEvent: { layout: { height: 80, width: 320, x: 0, y: 110 } } };
  await act(async () => {
    screen.getByTestId('history-turn-turn-1').props.onLayout(firstEvent);
    screen.getByTestId('history-turn-turn-2').props.onLayout(secondEvent);
    firstEvent.nativeEvent = null as never;
    secondEvent.nativeEvent = null as never;
  });

  expect(screen.getByText('Second response')).toBeTruthy();
});
