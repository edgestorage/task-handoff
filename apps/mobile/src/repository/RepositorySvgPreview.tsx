import { Component, useMemo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { parse, SvgAst, type XmlAST } from 'react-native-svg';

import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

function localSvg(node: XmlAST) {
  for (const [name, value] of Object.entries(node.props)) {
    if (/^on/i.test(name)) delete node.props[name];
    if (/^(?:href|xlinkHref|src)$/i.test(name) && !(typeof value === 'string' && value.startsWith('#'))) {
      throw new Error('SVG resource is not local to this document');
    }
  }
  for (const child of node.children) if (typeof child !== 'string') localSvg(child);
  return node;
}

function parseSvg(content: string) {
  try {
    const ast = parse(content, localSvg);
    if (ast?.tag !== 'svg') return null;
    const { width, height, viewBox } = ast.props;
    if (!viewBox && Number(width) > 0 && Number(height) > 0) ast.props.viewBox = `0 0 ${width} ${height}`;
    return ast;
  } catch {
    return null;
  }
}

class SvgBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function RepositorySvgPreview({ content, path }: { content: string; path: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const ast = useMemo(() => parseSvg(content), [content]);
  const failure = <Text style={{ color: colors.textMuted }}>{t('attachments.loadFailed')}</Text>;
  if (!ast) return <View style={styles.frame}>{failure}</View>;
  return <View accessibilityLabel={path} accessibilityRole="image" style={[styles.frame, styles.canvas]} testID="repository-svg-preview">
    <SvgBoundary fallback={failure}>
      <SvgAst ast={ast} override={{ width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid meet' }} />
    </SvgBoundary>
  </View>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  canvas: { backgroundColor: '#909090' },
});
