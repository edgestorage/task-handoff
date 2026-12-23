import type { ImageSourcePropType } from 'react-native';

import type { IconName } from '../Icon';
import type { AiAgentKind } from '../AiAgentIcon';

/**
 * Platform-neutral description of a floating (iOS style) menu. Android renders it
 * with `FloatingMenu`; iOS keeps using the native SwiftUI/UIKit menus.
 */
export type FloatingMenuItem = {
  key: string;
  label: string;
  subtitle?: string;
  icon?: IconName;
  agentIcon?: AiAgentKind;
  iconSource?: ImageSourcePropType;
  iconColor?: string;
  destructive?: boolean;
  disabled?: boolean;
  /** Renders a leading checkmark instead of the icon. */
  selected?: boolean;
  /** Opens a nested page inside the same card and shows a trailing chevron. */
  submenu?: FloatingMenuPage;
  onPress?(): void;
};

export type FloatingMenuBlock =
  /** Bold menu title, like SwiftUI `Menu(title:)`. */
  | { type: 'title'; key: string; label: string }
  /** Muted group label above a group of items. */
  | { type: 'section'; key: string; label: string }
  | { type: 'divider'; key: string }
  | { type: 'item'; key: string; item: FloatingMenuItem };

export type FloatingMenuPage = {
  /** Title shown above a nested page. */
  title?: string;
  blocks: FloatingMenuBlock[];
  /** Renders a fixed search field above the scrollable rows. */
  search?: { emptyLabel: string; placeholder: string };
  /** Uses single-line, lower-height rows for long scannable lists. */
  dense?: boolean;
};

export function floatingMenuHasLeadingIcon(blocks: FloatingMenuBlock[]) {
  return blocks.some((block) => block.type === 'item' && Boolean(block.item.icon || block.item.agentIcon || block.item.iconSource || block.item.selected));
}
