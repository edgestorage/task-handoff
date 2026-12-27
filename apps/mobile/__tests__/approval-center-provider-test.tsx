import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { AccessibilityInfo, Keyboard, Pressable, Text, View } from 'react-native';

import type { ApprovalCenterItem } from '@task-handoff/control-plane-client';

import {
  MobileApprovalCenterProvider,
  useApprovalCenterOcclusion,
  useMobileApprovalCenter,
} from '../src/approval-center/use-mobile-approval-center';
import { MobileI18nProvider } from '../src/i18n';

type MockController = {
  items: ApprovalCenterItem[];
  listeners: Set<() => void>;
  publish(items: ApprovalCenterItem[]): void;
};

const mockControllers: MockController[] = [];
let mockControlPlaneId = 'cp_a';
let mockInitialItems: ApprovalCenterItem[] = [];
const mockRuntimeApi = {};
const mockRegister = jest.fn(() => () => undefined);
const mockCoordinator = { register: mockRegister };

const mockIsScreenReaderEnabled = jest.fn(async () => false);
const mockAnnounceForAccessibility = jest.fn();
Object.defineProperties(AccessibilityInfo, {
  isScreenReaderEnabled: { configurable: true, value: mockIsScreenReaderEnabled },
  announceForAccessibility: { configurable: true, value: mockAnnounceForAccessibility },
});

jest.mock('../src/approval-center/controller', () => ({
  MobileApprovalCenterController: class {
    items = [] as ApprovalCenterItem[];
    listeners = new Set<() => void>();
    snapshotValue = {
      items: [] as ApprovalCenterItem[],
      sources: {},
      actions: {},
    };
    constructor() {
      this.items = [...mockInitialItems];
      this.snapshotValue = { ...this.snapshotValue, items: this.items };
      mockControllers.push(this as unknown as MockController);
    }
    snapshot = () => this.snapshotValue;
    subscribe = (listener: () => void) => {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    };
    start = jest.fn(async () => undefined);
    stop = jest.fn();
    setOnline = jest.fn();
    offline = jest.fn();
    onConnectionError = jest.fn();
    syncAiSessions = jest.fn();
    syncDirectory = jest.fn();
    retry = jest.fn(async () => undefined);
    decide = jest.fn(async () => undefined);
    publish(items: ApprovalCenterItem[]) {
      this.items = items;
      this.snapshotValue = { ...this.snapshotValue, items };
      for (const listener of this.listeners) listener();
    }
  },
}));

jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => ({
    phase: 'connected',
    controlPlaneId: mockControlPlaneId,
    api: mockRuntimeApi,
    aiSessionsCapability: true,
    storyCapability: true,
    nodeCapability: true,
    coordinator: mockCoordinator,
  }),
}));

const item = {
  type: 'operation-approval',
  key: 'cp_a:operation-approval:apr_a',
  controlPlaneId: 'cp_a',
  request: {
    id: 'apr_a',
    operation: 'instance.delete',
    targetId: 'ins_a',
    createdAt: '2026-10-31T00:10:00.000Z',
    expiresAt: '2026-10-31T01:10:00.000Z',
  },
} as ApprovalCenterItem;

function Harness() {
  const center = useMobileApprovalCenter();
  return <>
    <Text testID="pending">{center.pendingCount}</Text>
    <Text testID="expanded">{String(center.expanded)}</Text>
    <Text testID="preferred">{String(center.preferredExpanded)}</Text>
    <Text testID="obstruction">{center.obstructionHeight}</Text>
    <Text testID="fab-side">{center.dockSide}</Text>
    <Text testID="fab-ratio">{center.verticalRatio}</Text>
    <Text testID="edge-hidden">{String(center.edgeHidden)}</Text>
    <Text testID="header-inset">{center.headerInset}</Text>
    <Pressable testID="toggle" onPress={center.expandOrCollapse}><Text>Toggle</Text></Pressable>
    <Pressable testID="collapse" onPress={center.collapse}><Text>Collapse</Text></Pressable>
    <Pressable testID="hide-left" onPress={() => center.setFabPlacement({ dockSide: 'left', verticalRatio: 0.75, visibility: 'edge-hidden' })}><Text>Hide left</Text></Pressable>
    <Pressable testID="hide-right" onPress={() => center.setFabPlacement({ dockSide: 'right', verticalRatio: 0.25, visibility: 'edge-hidden' })}><Text>Hide right</Text></Pressable>
    <Pressable testID="reveal" onPress={center.revealAndExpand}><Text>Reveal</Text></Pressable>
    <Pressable testID="register-header" onPress={() => center.registerHeaderInset(132)}><Text>Register header</Text></Pressable>
  </>;
}

function OcclusionHarness({ kind, height, active }: {
  kind: 'composer' | 'detail' | 'modal';
  height: number;
  active: boolean;
}) {
  useApprovalCenterOcclusion(kind, active, height);
  return <Harness />;
}

function tree(occlusion?: { kind: 'composer' | 'detail' | 'modal'; height: number; active: boolean }) {
  return <MobileI18nProvider><MobileApprovalCenterProvider>
    {occlusion ? <OcclusionHarness {...occlusion} /> : <Harness />}
  </MobileApprovalCenterProvider></MobileI18nProvider>;
}

const PRIMARY_TABS = ['sessions', 'stories', 'apps', 'instances'] as const;

function TabSurfaceHarness() {
  const [activeTab, setActiveTab] = useState<(typeof PRIMARY_TABS)[number]>('sessions');
  const center = useMobileApprovalCenter();
  return <>
    {PRIMARY_TABS.map((tab) => <Pressable key={tab} testID={`tab-${tab}`} onPress={() => setActiveTab(tab)}>
      <Text>{tab}</Text>
    </Pressable>)}
    <View testID={`surface-${activeTab}`}>
      <Text testID="pending">{center.pendingCount}</Text>
      <Text testID="expanded">{String(center.expanded)}</Text>
      <Text testID="preferred">{String(center.preferredExpanded)}</Text>
      <Text testID="scroll">{center.scrollOffset}</Text>
      <Text testID="selected">{center.selectedKey ?? ''}</Text>
      <Text testID="fab-side">{center.dockSide}</Text>
      <Text testID="fab-ratio">{center.verticalRatio}</Text>
      <Pressable testID="toggle" onPress={center.expandOrCollapse}><Text>Toggle</Text></Pressable>
      <Pressable testID="scroll-forward" onPress={() => center.setScrollOffset(144)}><Text>Scroll</Text></Pressable>
      <Pressable testID="select-item" onPress={() => center.selectItem(item.key)}><Text>Select</Text></Pressable>
      <Pressable testID="dock-left" onPress={() => center.setFabPlacement({ dockSide: 'left', verticalRatio: 0.4, visibility: 'docked' })}><Text>Dock left</Text></Pressable>
    </View>
  </>;
}

function tabsTree() {
  return <MobileI18nProvider><MobileApprovalCenterProvider><TabSurfaceHarness /></MobileApprovalCenterProvider></MobileI18nProvider>;
}

beforeEach(() => {
  jest.useFakeTimers();
  mockIsScreenReaderEnabled.mockReset().mockResolvedValue(false);
  mockAnnounceForAccessibility.mockReset();
  mockRegister.mockClear();
  mockControllers.length = 0;
  mockControlPlaneId = 'cp_a';
  mockInitialItems = [item];
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('zero pending removes all presentation state and the next pending item appears collapsed', async () => {
  const screen = await render(tree());
  await fireEvent.press(screen.getByTestId('toggle'));
  await waitFor(() => expect(screen.getByTestId('preferred')).toHaveTextContent('true'));

  const controller = mockControllers.at(-1)!;
  await act(async () => { controller.publish([]); });
  await waitFor(() => expect(screen.getByTestId('pending')).toHaveTextContent('0'));
  await waitFor(() => expect(screen.getByTestId('preferred')).toHaveTextContent('false'));

  await act(async () => { controller.publish([item]); });
  await waitFor(() => expect(screen.getByTestId('pending')).toHaveTextContent('1'));
  expect(screen.getByTestId('expanded')).toHaveTextContent('false');
  expect(screen.getByTestId('preferred')).toHaveTextContent('false');
});

test('subscribes to instance and browser approvals over the shared event stream', async () => {
  await render(tree());

  expect(mockRegister).toHaveBeenCalledWith(expect.objectContaining({
    key: 'mobile-approval-center',
    topics: expect.arrayContaining(['instances', 'browser']),
  }));
});

test('switching Control Plane cancels the prior interaction state and starts the next profile collapsed', async () => {
  const screen = await render(tabsTree());
  await fireEvent.press(screen.getByTestId('tab-stories'));
  await fireEvent.press(screen.getByTestId('toggle'));
  await waitFor(() => expect(screen.getByTestId('preferred')).toHaveTextContent('true'));
  await fireEvent.press(screen.getByTestId('dock-left'));
  await fireEvent.press(screen.getByTestId('select-item'));
  await fireEvent.press(screen.getByTestId('scroll-forward'));

  mockControlPlaneId = 'cp_b';
  mockInitialItems = [{
    ...item,
    key: 'cp_b:operation-approval:apr_b',
    controlPlaneId: 'cp_b',
  }];
  await screen.rerender(tabsTree());

  expect(mockControllers.length).toBeGreaterThanOrEqual(2);
  expect(screen.getByTestId('surface-stories')).toBeTruthy();
  expect(screen.getByTestId('pending')).toHaveTextContent('1');
  expect(screen.getByTestId('expanded')).toHaveTextContent('false');
  expect(screen.getByTestId('preferred')).toHaveTextContent('false');
  expect(screen.getByTestId('scroll')).toHaveTextContent('0');
  expect(screen.getByTestId('selected')).toBeEmptyElement();
  expect(screen.getByTestId('fab-side')).toHaveTextContent('right');
  expect(screen.getByTestId('fab-ratio')).toHaveTextContent('1');
});

test('switching all four primary tab surfaces preserves one provider interaction state', async () => {
  const screen = await render(tabsTree());
  await fireEvent.press(screen.getByTestId('toggle'));
  await fireEvent.press(screen.getByTestId('scroll-forward'));
  await fireEvent.press(screen.getByTestId('select-item'));
  await fireEvent.press(screen.getByTestId('dock-left'));
  expect(mockControllers).toHaveLength(1);

  for (const tab of PRIMARY_TABS) {
    await fireEvent.press(screen.getByTestId(`tab-${tab}`));
    expect(screen.getByTestId(`surface-${tab}`)).toBeTruthy();
    expect(screen.getByTestId('pending')).toHaveTextContent('1');
    expect(screen.getByTestId('expanded')).toHaveTextContent('true');
    expect(screen.getByTestId('preferred')).toHaveTextContent('true');
    expect(screen.getByTestId('scroll')).toHaveTextContent('144');
    expect(screen.getByTestId('selected')).toHaveTextContent(item.key);
    expect(screen.getByTestId('fab-side')).toHaveTextContent('left');
    expect(screen.getByTestId('fab-ratio')).toHaveTextContent('0.4');
    expect(mockControllers).toHaveLength(1);
  }
});

test('edge hiding collapses the panel and revealing it restores the expanded surface', async () => {
  const screen = await render(tree());
  await fireEvent.press(screen.getByTestId('toggle'));
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');

  await fireEvent.press(screen.getByTestId('hide-right'));
  expect(screen.getByTestId('edge-hidden')).toHaveTextContent('true');
  expect(screen.getByTestId('fab-side')).toHaveTextContent('right');
  expect(screen.getByTestId('fab-ratio')).toHaveTextContent('0.25');
  expect(screen.getByTestId('expanded')).toHaveTextContent('false');

  await fireEvent.press(screen.getByTestId('reveal'));
  expect(screen.getByTestId('edge-hidden')).toHaveTextContent('false');
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');

  await fireEvent.press(screen.getByTestId('collapse'));
  expect(screen.getByTestId('expanded')).toHaveTextContent('false');

  await fireEvent.press(screen.getByTestId('hide-left'));
  expect(screen.getByTestId('edge-hidden')).toHaveTextContent('true');
  expect(screen.getByTestId('fab-side')).toHaveTextContent('left');
  expect(screen.getByTestId('fab-ratio')).toHaveTextContent('0.75');

  const controller = mockControllers.at(-1)!;
  await act(async () => { controller.publish([]); });
  await waitFor(() => expect(screen.getByTestId('pending')).toHaveTextContent('0'));
  expect(screen.getByTestId('edge-hidden')).toHaveTextContent('false');
  expect(screen.getByTestId('expanded')).toHaveTextContent('false');
});

test('focused header height is registered as the drag upper boundary input', async () => {
  const screen = await render(tree());
  expect(screen.getByTestId('header-inset')).toHaveTextContent('0');

  await fireEvent.press(screen.getByTestId('register-header'));
  expect(screen.getByTestId('header-inset')).toHaveTextContent('132');
});


test('keyboard obstruction temporarily collapses the panel and restores the user preference afterward', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
  let showKeyboard: ((event: { endCoordinates: { height: number } }) => void) | undefined;
  let hideKeyboard: (() => void) | undefined;
  jest.spyOn(Keyboard, 'addListener').mockImplementation((event, listener) => {
    if (event === 'keyboardDidShow') showKeyboard = listener as typeof showKeyboard;
    if (event === 'keyboardDidHide') hideKeyboard = listener as typeof hideKeyboard;
    return { remove: jest.fn() } as unknown as ReturnType<typeof Keyboard.addListener>;
  });

  const screen = await render(tree());
  await fireEvent.press(screen.getByTestId('toggle'));
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');

  await act(async () => { showKeyboard?.({ endCoordinates: { height: 310 } }); });
  expect(screen.getByTestId('preferred')).toHaveTextContent('true');
  expect(screen.getByTestId('expanded')).toHaveTextContent('false');
  expect(screen.getByTestId('obstruction')).toHaveTextContent('310');

  await fireEvent.press(screen.getByTestId('toggle'));
  expect(dismiss).toHaveBeenCalledTimes(1);
  await act(async () => { hideKeyboard?.(); });
  expect(screen.getByTestId('obstruction')).toHaveTextContent('0');
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');
});

test('the composer reserves space for the open list and only a modal blocks expansion', async () => {
  const screen = await render(tree({ kind: 'composer', height: 220, active: true }));
  await fireEvent.press(screen.getByTestId('toggle'));

  expect(screen.getByTestId('preferred')).toHaveTextContent('true');
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');
  expect(screen.getByTestId('obstruction')).toHaveTextContent('220');

  await screen.rerender(tree({ kind: 'composer', height: 220, active: false }));
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');
  expect(screen.getByTestId('obstruction')).toHaveTextContent('0');

  await screen.rerender(tree({ kind: 'modal', height: 0, active: true }));
  expect(screen.getByTestId('preferred')).toHaveTextContent('true');
  expect(screen.getByTestId('expanded')).toHaveTextContent('false');

  await screen.rerender(tree({ kind: 'modal', height: 0, active: false }));
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');
});

test('approval interactions do not rerender a workspace that only reports its composer height', async () => {
  const renders = jest.fn();
  function Workspace() {
    useApprovalCenterOcclusion('composer', true, 160);
    renders();
    return null;
  }
  const screen = await render(<MobileI18nProvider><MobileApprovalCenterProvider>
    <Workspace />
    <TabSurfaceHarness />
  </MobileApprovalCenterProvider></MobileI18nProvider>);
  renders.mockClear();
  await fireEvent.press(screen.getByTestId('toggle'));
  await fireEvent.press(screen.getByTestId('scroll-forward'));
  expect(screen.getByTestId('expanded')).toHaveTextContent('true');
  expect(renders).not.toHaveBeenCalled();
});


test('debounces pending count accessibility announcements to the final value', async () => {
  mockIsScreenReaderEnabled.mockResolvedValue(true);
  const screen = await render(tree());
  const controller = mockControllers.at(-1)!;

  await act(async () => {
    controller.publish([]);
    controller.publish([item]);
    await jest.advanceTimersByTimeAsync(400);
  });

  expect(mockAnnounceForAccessibility).toHaveBeenCalledTimes(1);
  expect(mockAnnounceForAccessibility).toHaveBeenCalledWith('1 approval pending');
  expect(screen.getByTestId('pending')).toHaveTextContent('1');
});
