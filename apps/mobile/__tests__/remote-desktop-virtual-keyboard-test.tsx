import { act, fireEvent, render } from '@testing-library/react-native';
import { Dimensions, StyleSheet } from 'react-native';

import { RemoteDesktopKeyboardBar, RemoteDesktopVirtualKeyboard } from '../src/remote-desktop/RemoteDesktopVirtualKeyboard';
import {
  EMPTY_REMOTE_DESKTOP_MODIFIER_STATE,
  REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES,
  lockRemoteDesktopModifier,
  releaseArmedRemoteDesktopModifiers,
  remoteDesktopModifierBitMask,
  tapRemoteDesktopModifier,
} from '../src/remote-desktop/virtual-keyboard';

jest.mock('../src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
const mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => mockInsets }));

test('Shift changes the displayed and accessible ABC keys without changing physical key codes', async () => {
  const sendKey = jest.fn();
  const screen = await render(<RemoteDesktopVirtualKeyboard enabled onCollapse={jest.fn()} onMode={jest.fn()} sendKey={sendKey} />);
  await fireEvent.press(screen.getByText('ABC'));
  const labels = () => screen.getAllByRole('button').map((button) => button.props.accessibilityLabel);
  const initial = labels();
  await fireEvent(screen.getByLabelText('Shift'), 'pressIn');
  expect(sendKey.mock.calls).toEqual([['ShiftLeft', true, 4]]);
  expect({ initial, shifted: labels() }).toMatchObject({
    initial: expect.arrayContaining(['q', 'a', 'z', '1', '2', ',', '.', '/']),
    shifted: expect.arrayContaining(['Q', 'A', 'Z', ...'!@#$%^&*()', '<', '>', '?']),
  });
  expect(screen.getByText('@')).toBeTruthy();
  await fireEvent(screen.getByLabelText('@'), 'pressIn');
  await fireEvent(screen.getByLabelText('@'), 'pressOut');
  expect(sendKey.mock.calls).toEqual([
    ['ShiftLeft', true, 4], ['Digit2', true, 4], ['Digit2', false, 4], ['ShiftLeft', false, 0],
  ]);
  expect(labels()).toEqual(initial);
  expect(screen.getByText('2')).toBeTruthy();
});

test('disabling the mounted keyboard clears both held Shift and the selected keycap', async () => {
  const sendKey = jest.fn();
  const keyboard = (enabled: boolean) => <RemoteDesktopVirtualKeyboard enabled={enabled} onCollapse={jest.fn()} onMode={jest.fn()} sendKey={sendKey} />;
  const screen = await render(keyboard(true));
  await fireEvent.press(screen.getByText('ABC'));
  await fireEvent(screen.getByLabelText('Shift'), 'pressIn');
  await fireEvent(screen.getByLabelText('Shift'), 'longPress');
  await screen.rerender(keyboard(false));
  await screen.rerender(keyboard(true));
  expect(sendKey.mock.calls).toEqual([['ShiftLeft', true, 4], ['ShiftLeft', false, 0]]);
  expect(screen.getByLabelText('Shift').props.accessibilityState.selected).toBe(false);
  expect(screen.getByText('a')).toBeTruthy();
});

test('locked Shift follows the typing pages and combines with one-shot Ctrl without remapping the numpad', async () => {
  const sendKey = jest.fn();
  const screen = await render(<RemoteDesktopVirtualKeyboard enabled onCollapse={jest.fn()} onMode={jest.fn()} sendKey={sendKey} />);
  await fireEvent(screen.getByLabelText('Shift'), 'pressIn');
  await fireEvent(screen.getByLabelText('Shift'), 'longPress');
  await fireEvent.press(screen.getByText('ABC'));
  await fireEvent(screen.getByLabelText('Ctrl'), 'pressIn');
  await fireEvent(screen.getByLabelText('A'), 'pressIn');
  await fireEvent(screen.getByLabelText('A'), 'pressOut');
  expect(screen.getByText('A')).toBeTruthy();
  await fireEvent.press(screen.getByText('#+='));
  await fireEvent(screen.getByLabelText('{'), 'pressIn');
  await fireEvent(screen.getByLabelText('{'), 'pressOut');
  await fireEvent.press(screen.getByText('Num'));
  await fireEvent(screen.getByLabelText('1'), 'pressIn');
  await fireEvent(screen.getByLabelText('1'), 'pressOut');
  await fireEvent.press(screen.getByText('ABC'));
  await fireEvent(screen.getByLabelText('Shift'), 'pressIn');
  expect(screen.getByText('a')).toBeTruthy();
  expect(sendKey.mock.calls).toEqual([
    ['ShiftLeft', true, 4], ['ControlLeft', true, 5], ['KeyA', true, 5], ['KeyA', false, 5], ['ControlLeft', false, 4],
    ['BracketLeft', true, 4], ['BracketLeft', false, 4], ['Numpad1', true, 4], ['Numpad1', false, 4], ['ShiftLeft', false, 0],
  ]);
});

test('pages have stable height, unique physical keys and a phone-style typing row', () => {
  for (const page of REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES) {
    const codes = page.rows.flat().map((key) => key.code);
    expect(page.rows).toHaveLength(6);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual(expect.arrayContaining(['ShiftLeft', 'Backspace', 'ControlLeft', 'AltLeft', 'MetaLeft']));
  }
  const abc = REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES.find((page) => page.id === 'abc');
  expect(abc?.rows[4].map((key) => key.label)).toEqual(['Shift', ...'zxcvbnm', '⌫']);
});

test('rotating to landscape compacts the grid inside the safe area without losing one-shot Shift', async () => {
  const original = { screen: Dimensions.get('screen'), window: Dimensions.get('window') };
  const resize = (width: number, height: number) => {
    const metrics = { width, height, scale: 3, fontScale: 1 };
    Dimensions.set({ screen: metrics, window: metrics });
  };
  const sendKey = jest.fn();
  try {
    resize(390, 844);
    const screen = await render(<RemoteDesktopVirtualKeyboard enabled onCollapse={jest.fn()} onMode={jest.fn()} sendKey={sendKey} />);
    await fireEvent.press(screen.getByText('ABC'));
    await fireEvent(screen.getByLabelText('Shift'), 'pressIn');
    const rowHeight = () => StyleSheet.flatten(screen.getByLabelText('!').parent?.props.style).height;
    const pageBar = () => screen.getByRole('tab', { name: 'ABC' }).parent?.parent;
    const modeBar = () => screen.getByTestId('remote-desktop-keyboard-collapse').parent;
    expect(rowHeight()).toBe(44);
    expect(pageBar()).not.toBe(modeBar());
    mockInsets.left = 44;
    mockInsets.right = 44;
    await act(async () => { resize(844, 390); });
    expect(rowHeight()).toBe(32);
    expect(pageBar()).toBe(modeBar());
    expect(StyleSheet.flatten(screen.getByTestId('remote-desktop-virtual-keyboard').props.style))
      .toMatchObject({ paddingLeft: 44, paddingRight: 44 });
    expect(sendKey.mock.calls).toEqual([['ShiftLeft', true, 4]]);
    await screen.unmount();
  } finally {
    mockInsets.left = 0;
    mockInsets.right = 0;
    await act(async () => { Dimensions.set(original); });
  }
});

test('the function page exposes hardware function and navigation keys', () => {
  const fn = REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES.find((page) => page.id === 'fn');
  const codes = fn?.rows.flat().map((key) => key.code) ?? [];
  for (let value = 1; value <= 12; value += 1) expect(codes).toContain(`F${value}`);
  expect(codes).toEqual(expect.arrayContaining(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']));
});

test('one-shot modifiers release after input while locked modifiers stay down', () => {
  let state = tapRemoteDesktopModifier(EMPTY_REMOTE_DESKTOP_MODIFIER_STATE, 'ctrl').state;
  expect(state.ctrl).toBe('armed');
  expect(remoteDesktopModifierBitMask(state)).toBe(1);
  const released = releaseArmedRemoteDesktopModifiers(state);
  expect(released.released).toEqual(['ctrl']);
  expect(released.state.ctrl).toBe('off');

  state = lockRemoteDesktopModifier(EMPTY_REMOTE_DESKTOP_MODIFIER_STATE, 'shift').state;
  expect(state.shift).toBe('locked');
  expect(releaseArmedRemoteDesktopModifiers(state).state.shift).toBe('locked');
});

test('the keyboard bar keeps a separate collapse action on the right', async () => {
  const onCollapse = jest.fn();
  const onMode = jest.fn();
  const screen = await render(<RemoteDesktopKeyboardBar mode="system" onCollapse={onCollapse} onMode={onMode} />);
  await fireEvent.press(screen.getByTestId('remote-desktop-keyboard-collapse'));
  await fireEvent.press(screen.getByText('remoteDesktop.virtualKeyboard'));
  expect(onCollapse).toHaveBeenCalledTimes(1);
  expect(onMode).toHaveBeenCalledWith('virtual');
});

test('virtual keys send down/up and apply a one-shot Ctrl modifier', async () => {
  const sendKey = jest.fn();
  const screen = await render(<RemoteDesktopVirtualKeyboard enabled onCollapse={jest.fn()} onMode={jest.fn()} sendKey={sendKey} />);

  const f1 = screen.getByLabelText('F1');
  await act(async () => { fireEvent(f1, 'pressIn'); });
  await act(async () => { fireEvent(f1, 'pressOut'); });
  expect(sendKey).toHaveBeenNthCalledWith(1, 'F1', true, 0);
  expect(sendKey).toHaveBeenNthCalledWith(2, 'F1', false, 0);

  sendKey.mockClear();
  const ctrl = screen.getByLabelText('Ctrl');
  await act(async () => { fireEvent(ctrl, 'pressIn'); });
  await act(async () => { fireEvent(f1, 'pressIn'); });
  await act(async () => { fireEvent(f1, 'pressOut'); });
  expect(sendKey.mock.calls).toEqual([
    ['ControlLeft', true, 1],
    ['F1', true, 1],
    ['F1', false, 1],
    ['ControlLeft', false, 0],
  ]);
});

test('long-pressing a virtual modifier locks it until tapped again', async () => {
  const sendKey = jest.fn();
  const screen = await render(<RemoteDesktopVirtualKeyboard enabled onCollapse={jest.fn()} onMode={jest.fn()} sendKey={sendKey} />);
  const ctrl = screen.getByLabelText('Ctrl');
  const f1 = screen.getByLabelText('F1');

  await act(async () => { fireEvent(ctrl, 'pressIn'); });
  await act(async () => { fireEvent(ctrl, 'longPress'); });
  sendKey.mockClear();
  await act(async () => { fireEvent(f1, 'pressIn'); });
  await act(async () => { fireEvent(f1, 'pressOut'); });
  expect(sendKey.mock.calls).toEqual([
    ['F1', true, 1],
    ['F1', false, 1],
  ]);

  await act(async () => { fireEvent(ctrl, 'pressIn'); });
  expect(sendKey).toHaveBeenLastCalledWith('ControlLeft', false, 0);
});

test('unmounting the virtual keyboard releases held remote keys', async () => {
  const sendKey = jest.fn();
  const screen = await render(<RemoteDesktopVirtualKeyboard enabled onCollapse={jest.fn()} onMode={jest.fn()} sendKey={sendKey} />);
  const ctrl = screen.getByLabelText('Ctrl');
  await act(async () => { fireEvent(ctrl, 'pressIn'); });
  sendKey.mockClear();
  await act(async () => { screen.unmount(); });
  expect(sendKey).toHaveBeenCalledWith('ControlLeft', false, 0);
});
