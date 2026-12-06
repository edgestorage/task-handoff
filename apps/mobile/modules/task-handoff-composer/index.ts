import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { Ref } from 'react';
import { Platform, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import type { AiSessionMentionSpan, AiSessionReference } from '@task-handoff/protocol/ai-sessions';

export type NativeComposerSnapshot = {
  generation: number;
  revision: number;
  text: string;
  mentions: AiSessionMentionSpan[];
  start: number;
  end: number;
  composing: boolean;
};

export type NativeComposerHandle = {
  blurInput(): Promise<void>;
  focusInput(cursor?: number): Promise<void>;
  isCurrent(revision: number): Promise<boolean>;
  replaceRange(revision: number, start: number, end: number, replacement: string): Promise<boolean>;
};

export type NativeComposerMenuKey = 'previous' | 'next' | 'select' | 'close';

type NativeComposerProps = ViewProps & {
  ref?: Ref<NativeComposerHandle>;
  document: string;
  editable: boolean;
  inputLabel: string;
  placeholder: string;
  verticalAlignment?: 'top' | 'center';
  textColor: string;
  chipTextColor: string;
  chipBackgroundColor: string;
  placeholderColor: string;
  menuOpen: boolean;
  onSnapshot(event: NativeSyntheticEvent<NativeComposerSnapshot>): void;
  onContentHeight(event: NativeSyntheticEvent<{ height: number }>): void;
  onFocusChange(event: NativeSyntheticEvent<{ focused: boolean }>): void;
  onMentionPress(event: NativeSyntheticEvent<AiSessionReference>): void;
  onMenuKey(event: NativeSyntheticEvent<{ key: NativeComposerMenuKey }>): void;
};

export const NativeComposer = Platform.OS !== 'web' && requireOptionalNativeModule('TaskHandoffComposer')
  ? requireNativeView<NativeComposerProps>('TaskHandoffComposer') : undefined;
