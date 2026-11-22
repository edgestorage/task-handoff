import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { NewSessionContextMenu } from '../ai-sessions/NewSessionContextMenu';
import type { AnchoredSelectOption } from '../components/AnchoredSelectMenu';
import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

type Props = {
  canGoBack: boolean;
  canGoForward: boolean;
  connected: boolean;
  creating: boolean;
  pane: boolean;
  resource?: boolean;
  tabs: AnchoredSelectOption[];
  selectedTabId: string;
  moreOptions: AnchoredSelectOption[];
  onBack(): void;
  onForward(): void;
  onNew(): void;
  onSelectTab(value: string): void;
  onMore(value: string): void;
};

export function BrowserToolbar(props: Props) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  return <SafeAreaView edges={props.pane ? [] : ['bottom', 'left', 'right']} style={[styles.footer, { backgroundColor: colors.surface, borderTopColor: colors.workbenchCardBorder }]}>
    <View style={styles.toolbar}>
      <View style={styles.slot}><ToolbarButton disabled={!props.connected || !props.canGoBack} label={t('browser.back')} onPress={props.onBack}>
        <Icon color={colors.text} name="chevron-back" size={24} />
      </ToolbarButton></View>
      <View style={styles.slot}><ToolbarButton disabled={!props.connected || !props.canGoForward} label={t('browser.forward')} onPress={props.onForward}>
        <Icon color={colors.text} name="chevron-forward" size={24} />
      </ToolbarButton></View>
      {props.resource ? null : <>
        <View style={styles.slot}><ToolbarButton busy={props.creating} disabled={!props.connected || props.creating} label={t('browser.newTab')} onPress={props.onNew}>
          {props.creating ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={colors.primary} name="add" size={24} />}
        </ToolbarButton></View>
        <View style={styles.slot}><NewSessionContextMenu cancelLabel={t('common.cancel')} onSelect={props.onSelectTab} options={props.tabs} selectedValue={props.selectedTabId} title={t('browser.tabs')}>
          {(onPress) => <ToolbarButton label={t('browser.tabsCount', { count: props.tabs.length })} onPress={onPress}>
            <View style={styles.tabGlyph}>
              <View style={[styles.tabBehind, { borderColor: colors.text }]} />
              <View style={[styles.tabFront, { backgroundColor: colors.surface, borderColor: colors.text }]}><Text style={[styles.tabCount, { color: colors.text }]}>{props.tabs.length > 99 ? '99+' : props.tabs.length}</Text></View>
            </View>
          </ToolbarButton>}
        </NewSessionContextMenu></View>
      </>}
      <View style={styles.slot}><NewSessionContextMenu cancelLabel={t('common.cancel')} disabled={props.creating} options={props.moreOptions} selectedValue="" title={t('browser.browser')} onSelect={props.onMore}>
        {(onPress) => <ToolbarButton disabled={props.creating} label={t('browser.more')} onPress={onPress}>
          <Icon color={colors.text} name="ellipsis-horizontal" size={24} />
        </ToolbarButton>}
      </NewSessionContextMenu></View>
    </View>
  </SafeAreaView>;
}

function ToolbarButton({ busy = false, children, disabled = false, label, onPress }: {
  busy?: boolean; children: ReactNode; disabled?: boolean; label: string; onPress?: () => void;
}) {
  const { colors } = useMobileTheme();
  // iOS MenuView owns the gesture and intentionally supplies no JS onPress.
  // Only explicit state can disable a native menu trigger.
  return <Pressable accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ busy, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, disabled && styles.disabled, pressed && { backgroundColor: colors.surfaceHover }]}>
    {children}
  </Pressable>;
}

const styles = StyleSheet.create({
  footer: { borderTopWidth: StyleSheet.hairlineWidth },
  toolbar: { alignItems: 'center', alignSelf: 'center', flexDirection: 'row', justifyContent: 'center', maxWidth: 600, paddingHorizontal: 12, paddingVertical: 6, width: '100%' },
  slot: { alignItems: 'center', flex: 1, maxWidth: 96, minWidth: 44 },
  button: { alignItems: 'center', borderRadius: 14, height: 44, justifyContent: 'center', width: 44 },
  tabGlyph: { height: 25, width: 27 }, tabBehind: { borderRadius: 6, borderWidth: 1.25, height: 21, opacity: 0.35, position: 'absolute', right: 0, top: 0, width: 22 },
  tabFront: { alignItems: 'center', borderRadius: 6, borderWidth: 1.25, bottom: 0, height: 22, justifyContent: 'center', left: 0, minWidth: 23, paddingHorizontal: 2, position: 'absolute' },
  tabCount: { fontSize: 11, fontWeight: '500', lineHeight: 14 }, disabled: { opacity: 0.3 },
});
