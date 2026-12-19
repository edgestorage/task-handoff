export const FLOATING_PANEL_LABEL_CHROME_WIDTH = 10;
export const FLOATING_PANEL_TAB_CONTENT_GAP = 20;

export function floatingPanelLabelExtraWidth(labelWidth: number) {
  if (!Number.isFinite(labelWidth) || labelWidth <= 0) return Infinity;
  return Math.ceil(labelWidth) + FLOATING_PANEL_LABEL_CHROME_WIDTH;
}

export function floatingPanelLabelFits(input: {
  labelWidth: number;
  tabsWidth: number;
  tabContentWidth: number;
  labelShown: boolean;
}) {
  const extra = floatingPanelLabelExtraWidth(input.labelWidth);
  if (!Number.isFinite(extra) || !Number.isFinite(input.tabsWidth) || input.tabsWidth <= 0) return false;
  const reserve = Math.max(0, input.tabContentWidth) + FLOATING_PANEL_TAB_CONTENT_GAP;
  return input.labelShown
    ? input.tabsWidth >= reserve
    : input.tabsWidth - extra >= reserve;
}
