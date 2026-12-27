export type RemoteDesktopKeyboardMode = 'system' | 'virtual';
export type RemoteDesktopVirtualKeyboardPage = 'fn' | 'abc' | 'symbols' | 'num';
export type RemoteDesktopModifier = 'shift' | 'ctrl' | 'alt' | 'meta';
export type RemoteDesktopModifierStateValue = 'off' | 'armed' | 'locked';
export type RemoteDesktopModifierState = Record<RemoteDesktopModifier, RemoteDesktopModifierStateValue>;

export type RemoteDesktopVirtualKey = {
  code: string;
  label: string;
  shiftedLabel?: string;
  accessibilityLabel?: string;
  flex?: number;
  modifier?: RemoteDesktopModifier;
};

export type RemoteDesktopVirtualKeyboardPageDefinition = {
  id: RemoteDesktopVirtualKeyboardPage;
  label: string;
  rows: readonly (readonly RemoteDesktopVirtualKey[])[];
};

export const REMOTE_DESKTOP_MODIFIER_KEYS: Record<RemoteDesktopModifier, { code: string; bit: number }> = {
  shift: { code: 'ShiftLeft', bit: 4 },
  ctrl: { code: 'ControlLeft', bit: 1 },
  alt: { code: 'AltLeft', bit: 2 },
  meta: { code: 'MetaLeft', bit: 8 },
};

export const EMPTY_REMOTE_DESKTOP_MODIFIER_STATE: RemoteDesktopModifierState = {
  shift: 'off',
  ctrl: 'off',
  alt: 'off',
  meta: 'off',
};

const modifierOrder: RemoteDesktopModifier[] = ['shift', 'ctrl', 'alt', 'meta'];

const shift: RemoteDesktopVirtualKey = { code: REMOTE_DESKTOP_MODIFIER_KEYS.shift.code, label: 'Shift', modifier: 'shift' };
const backspace = { code: 'Backspace', label: '⌫', accessibilityLabel: 'Backspace' };
const space = { code: 'Space', label: 'Space', flex: 4 };
const enter = { code: 'Enter', label: 'Enter', flex: 2 };
const shortcuts: RemoteDesktopVirtualKey[] = [
  { code: 'Escape', label: 'Esc' },
  { code: 'Tab', label: 'Tab' },
  { code: REMOTE_DESKTOP_MODIFIER_KEYS.ctrl.code, label: 'Ctrl', modifier: 'ctrl' },
  { code: REMOTE_DESKTOP_MODIFIER_KEYS.alt.code, label: 'Alt', modifier: 'alt' },
  { code: REMOTE_DESKTOP_MODIFIER_KEYS.meta.code, label: 'Meta', modifier: 'meta' },
  { code: 'Delete', label: 'Del' },
];
const digits = Array.from('1234567890', (label, index) => ({
  code: `Digit${label}`, label, shiftedLabel: '!@#$%^&*()'[index],
}));
const letters = (row: string) => Array.from(row, (label) => ({
  code: `Key${label.toUpperCase()}`, label, shiftedLabel: label.toUpperCase(),
}));
const typingFooter = [
  { code: 'Comma', label: ',', shiftedLabel: '<' },
  { code: 'Period', label: '.', shiftedLabel: '>' },
  space,
  { code: 'Slash', label: '/', shiftedLabel: '?' },
  enter,
];
const arrows = [
  { code: 'ArrowLeft', label: '←', accessibilityLabel: 'Left arrow' },
  { code: 'ArrowUp', label: '↑', accessibilityLabel: 'Up arrow' },
  { code: 'ArrowDown', label: '↓', accessibilityLabel: 'Down arrow' },
  { code: 'ArrowRight', label: '→', accessibilityLabel: 'Right arrow' },
];

const functionKeys = (start: number, end: number): RemoteDesktopVirtualKey[] => (
  Array.from({ length: end - start + 1 }, (_, index) => {
    const value = start + index;
    return { code: `F${value}`, label: `F${value}` };
  })
);

export const REMOTE_DESKTOP_VIRTUAL_KEYBOARD_PAGES: readonly RemoteDesktopVirtualKeyboardPageDefinition[] = [
  {
    id: 'fn',
    label: 'Fn',
    rows: [
      [...shortcuts, shift, backspace],
      functionKeys(1, 6),
      functionKeys(7, 12),
      [
        { code: 'Insert', label: 'Ins' },
        { code: 'Home', label: 'Home' },
        { code: 'End', label: 'End' },
        { code: 'PageUp', label: 'PgUp' },
        { code: 'PageDown', label: 'PgDn' },
        { code: 'PrintScreen', label: 'PrtSc' },
      ],
      [{ code: 'ContextMenu', label: 'Menu' }, ...arrows],
      [space, enter],
    ],
  },
  {
    id: 'abc',
    label: 'ABC',
    rows: [
      shortcuts,
      digits,
      letters('qwertyuiop'),
      letters('asdfghjkl'),
      [{ ...shift, flex: 1.5 }, ...letters('zxcvbnm'), { ...backspace, flex: 1.5 }],
      typingFooter,
    ],
  },
  {
    id: 'symbols',
    label: '#+=',
    rows: [
      shortcuts,
      digits,
      [
        { code: 'Backquote', label: '`', shiftedLabel: '~' },
        { code: 'Minus', label: '-', shiftedLabel: '_' },
        { code: 'Equal', label: '=', shiftedLabel: '+' },
        { code: 'Backslash', label: '\\', shiftedLabel: '|' },
      ],
      [
        { code: 'BracketLeft', label: '[', shiftedLabel: '{' },
        { code: 'BracketRight', label: ']', shiftedLabel: '}' },
        { code: 'Semicolon', label: ';', shiftedLabel: ':' },
        { code: 'Quote', label: "'", shiftedLabel: '"' },
      ],
      [shift, ...arrows, backspace],
      typingFooter,
    ],
  },
  {
    id: 'num',
    label: 'Num',
    rows: [
      [...shortcuts, shift],
      [
        { code: 'NumLock', label: 'Num' },
        { code: 'NumpadDivide', label: '/' },
        { code: 'NumpadMultiply', label: '×' },
        { code: 'NumpadSubtract', label: '−' },
      ],
      [
        { code: 'Numpad7', label: '7' },
        { code: 'Numpad8', label: '8' },
        { code: 'Numpad9', label: '9' },
        { code: 'NumpadAdd', label: '+' },
      ],
      [
        { code: 'Numpad4', label: '4' },
        { code: 'Numpad5', label: '5' },
        { code: 'Numpad6', label: '6' },
        { code: 'NumpadEnter', label: 'Enter' },
      ],
      [
        { code: 'Numpad1', label: '1' },
        { code: 'Numpad2', label: '2' },
        { code: 'Numpad3', label: '3' },
        { code: 'NumpadEqual', label: '=' },
      ],
      [
        { code: 'Numpad0', label: '0', flex: 2 },
        { code: 'NumpadDecimal', label: '.', flex: 1 },
        backspace,
      ],
    ],
  },
];

export function remoteDesktopModifierBitMask(state: RemoteDesktopModifierState) {
  return modifierOrder.reduce((mask, modifier) => mask | (state[modifier] === 'off' ? 0 : REMOTE_DESKTOP_MODIFIER_KEYS[modifier].bit), 0);
}

export function activeRemoteDesktopModifiers(state: RemoteDesktopModifierState) {
  return modifierOrder.filter((modifier) => state[modifier] !== 'off');
}

export function tapRemoteDesktopModifier(state: RemoteDesktopModifierState, modifier: RemoteDesktopModifier) {
  const active = state[modifier] !== 'off';
  return {
    down: !active,
    state: { ...state, [modifier]: active ? 'off' as const : 'armed' as const },
  };
}

export function lockRemoteDesktopModifier(state: RemoteDesktopModifierState, modifier: RemoteDesktopModifier) {
  if (state[modifier] === 'locked') return { down: false, state };
  return {
    down: state[modifier] === 'off',
    state: { ...state, [modifier]: 'locked' as const },
  };
}

export function releaseArmedRemoteDesktopModifiers(state: RemoteDesktopModifierState) {
  const released = modifierOrder.filter((modifier) => state[modifier] === 'armed');
  if (!released.length) return { released, state };
  const next = { ...state };
  for (const modifier of released) next[modifier] = 'off';
  return { released, state: next };
}
