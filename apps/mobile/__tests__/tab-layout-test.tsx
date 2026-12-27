import { render, within } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import PrimaryTabsLayout from '../app/(tabs)/(main)/_layout';
import { MobileApprovalCenterLayout } from '../src/approval-center/MobileApprovalCenterLayout';
import { ScreenFlatList } from '../src/components/ScreenFlatList';

let mockRuntimePhase = 'connected';
let mockSegments = ['(tabs)', '(main)', 'inbox'];

jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useSegments: () => mockSegments }));

jest.mock('../src/approval-center/use-mobile-approval-center', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MobileApprovalCenterProvider: ({ children }: React.PropsWithChildren) => React.createElement(View, {
      testID: 'mobile-approval-provider',
    }, children),
    useApprovalCenterOcclusion: () => undefined,
  };
});

jest.mock('../src/approval-center/MobileApprovalCenterOverlay', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MobileApprovalCenterOverlay: ({ hasTabBar }: { hasTabBar: boolean }) => React.createElement(View, {
      testID: 'mobile-approval-overlay', accessibilityLabel: hasTabBar ? 'tabs' : 'stack',
    }),
  };
});

jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => ({ phase: mockRuntimePhase }),
}));

jest.mock('expo-router/unstable-native-tabs', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const Trigger = Object.assign(
    ({ children, hidden, name }: React.PropsWithChildren<{ hidden?: boolean; name?: string }>) => React.createElement(View, {
      accessibilityElementsHidden: hidden,
      testID: `native-tab-${name}`,
    }, children),
    {
      Icon: () => null,
      Label: ({ children }: React.PropsWithChildren) => React.createElement(Text, null, children),
      VectorIcon: () => null,
    },
  );
  const NativeTabs = Object.assign(
    ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement(View, {
      accessibilityLabel: JSON.stringify(props),
      testID: 'native-tabs',
    }, children),
    { Trigger },
  );
  return { NativeTabs };
});

describe('<PrimaryTabsLayout />', () => {
  beforeEach(() => { mockSegments = ['(tabs)', '(main)', 'inbox']; });

  test('mounts the native tabs without adding its own top inset', async () => {
    const screen = await render(
      <SafeAreaProvider initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 47, right: 0, bottom: 34, left: 0 },
      }}>
        <PrimaryTabsLayout />
      </SafeAreaProvider>,
    );

    expect(screen.getByTestId('native-tabs')).toBeTruthy();
    expect(screen.getByText('AI Sessions')).toBeTruthy();
    expect(screen.getByText('Stories')).toBeTruthy();
    expect(screen.getByText('App Sessions')).toBeTruthy();
    expect(screen.getByText('Instances')).toBeTruthy();
    expect(screen.getByTestId('primary-tabs-root')).toHaveStyle({ flex: 1 });
  });

  test('mounts one approval provider and overlay around all four primary tabs', async () => {
    const screen = await render(<MobileApprovalCenterLayout><PrimaryTabsLayout /></MobileApprovalCenterLayout>);
    const provider = screen.getByTestId('mobile-approval-provider');

    expect(screen.getAllByTestId('mobile-approval-provider')).toHaveLength(1);
    expect(screen.getAllByTestId('mobile-approval-overlay')).toHaveLength(1);
    expect(within(screen.getByTestId('primary-tabs-root')).getByLabelText('tabs')).toBeTruthy();
    expect(within(provider).getByTestId('native-tabs')).toBeTruthy();
    expect(within(provider).getAllByTestId(/^native-tab-/u, { includeHiddenElements: true })).toHaveLength(4);
  });

  test('keeps a single approval overlay on workspace routes and none on public pages', async () => {
    const tree = () => <MobileApprovalCenterLayout><PrimaryTabsLayout /></MobileApprovalCenterLayout>;
    const screen = await render(tree());
    for (const route of [
      'instances/[instanceId]', 'sessions/[instanceId]/[sessionId]', 'stories/[storyId]',
      'app-sessions/[instanceId]/[sessionId]', 'stories/[storyId]/documents/preview',
    ]) {
      mockSegments = route.split('/');
      await screen.rerender(tree());
      expect(screen.getByTestId('mobile-approval-overlay')).toHaveAccessibleName('stack');
      expect(within(screen.getByTestId('primary-tabs-root')).queryByTestId('mobile-approval-overlay')).toBeNull();
    }
    for (const route of ['profiles', 'cloud-account', 'cloud-account-security', 'control-planes/add', 'about', 'licenses/index']) {
      mockSegments = route.split('/');
      await screen.rerender(tree());
      expect(screen.queryByTestId('mobile-approval-overlay')).toBeNull();
    }
    mockSegments = ['(tabs)', '(main)', 'stories'];
    await screen.rerender(tree());
    expect(screen.getByTestId('mobile-approval-overlay')).toHaveAccessibleName('tabs');
  });

  test('shows approvals when opening a session directly without mounting the tabs', async () => {
    mockSegments = ['sessions', '[instanceId]', '[sessionId]'];
    const screen = await render(<MobileApprovalCenterLayout>{null}</MobileApprovalCenterLayout>);
    expect(screen.getByTestId('mobile-approval-overlay')).toHaveAccessibleName('stack');
  });

  test('leaves native sidebar adaptation to the platform', async () => {
    const screen = await render(<PrimaryTabsLayout />);
    const nativeTabsProps = JSON.parse(screen.getByTestId('native-tabs').props.accessibilityLabel);

    expect(nativeTabsProps).not.toHaveProperty('sidebarAdaptable');
  });

  test('keeps every native tab visible regardless of optional capabilities', async () => {
    const screen = await render(<PrimaryTabsLayout />);

    expect(screen.getAllByTestId(/^native-tab-/u, { includeHiddenElements: true })).toHaveLength(4);
    expect(screen.getByTestId('native-tab-stories', { includeHiddenElements: true }).props.accessibilityElementsHidden).not.toBe(true);
  });

  test('lets the native tab controller apply its bottom inset to screen lists', async () => {
    const screen = await render(
      <ScreenFlatList data={['entry']} renderItem={() => null} testID="screen-list" />,
    );

    expect(screen.getByTestId('screen-list').props.contentInsetAdjustmentBehavior).toBe('automatic');
  });

  test('floats the Control Plane status above the native tab bar instead of using a bottom accessory', async () => {
    mockRuntimePhase = 'control-plane-closed';
    const screen = await render(
      <SafeAreaProvider initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 47, right: 0, bottom: 34, left: 0 },
      }}>
        <PrimaryTabsLayout />
      </SafeAreaProvider>,
    );

    expect(screen.getByTestId('control-plane-closed-banner')).toBeTruthy();
    expect(screen.getByTestId('control-plane-closed-banner-position')).toHaveStyle({
      bottom: 90,
      position: 'absolute',
    });
    mockRuntimePhase = 'connected';
  });
});
