import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Dimensions, Easing, PixelRatio, Platform, Pressable, ScrollView, StyleSheet, Text, UIManager, View, type GestureResponderEvent, type TextStyle } from 'react-native';
import { UITextView as SelectableText } from '@bsky.app/react-native-uitextview';
import * as Clipboard from 'expo-clipboard';
import { Check, Copy } from 'lucide-react-native';
import Markdown, { AstRenderer, MarkdownIt, renderRules, type ASTNode, type RenderRules } from 'react-native-markdown-renderer';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { common, createLowlight } from 'lowlight';

import { useI18n } from '../i18n';
import { openSystemLink } from '../platform/links';
import { splitGraphemes } from './graphemes';
import { type FloatingMenuAnchor } from './menu/FloatingMenu';
import { MarkdownLinkMenu } from './MarkdownLinkMenu';
import { mobileMarkdownLinkTarget } from './markdown-link-target';
import { MarkdownImageContext, markdownImagePath } from './markdown-image';
import { useMobileTheme, type MobileThemeColors } from './theme';
import { mobileWebMetric, mobileWebType } from './mobile-web-typography';
import { useStreamingMarkdown } from './useStreamingMarkdown';

export { safeMarkdownLink } from './markdown-link-target';

// Keep one parser configuration for snapshots and streaming updates. Raw HTML is
// deliberately disabled: session output is untrusted and must remain text.
const markdownParser = MarkdownIt({
  breaks: true,
  html: false,
  linkify: false,
  typographer: true,
});
const validateLink = markdownParser.validateLink;
markdownParser.validateLink = (url: string) => validateLink(url) || (/^file:\/\//i.test(url) && Boolean(markdownImagePath(url)));
const codeHighlighter = createLowlight(common);
const TABLE_FIRST_COLUMN_WIDTH = 148;
const TABLE_COLUMN_WIDTH = 112;
const TABLE_FADE_WIDTH = 18;
export const SAFE_MARKDOWN_BODY_LINE_HEIGHT = 24;

function markdownTableColumnCount(node: ASTNode) {
  let count = 0;
  for (const section of node.children) {
    if (section.type !== 'thead' && section.type !== 'tbody') continue;
    for (const row of section.children) count = Math.max(count, row.children.length);
  }
  return count;
}

function markdownTableWidth(columnCount: number) {
  return TABLE_FIRST_COLUMN_WIDTH + Math.max(0, columnCount - 1) * TABLE_COLUMN_WIDTH;
}

function MarkdownTableScroll({
  children,
  fadeColor,
  styles,
  width,
}: {
  children: ReactNode;
  fadeColor: string;
  styles: ReturnType<typeof markdownStyles>;
  width: number;
}) {
  const [contentWidth, setContentWidth] = useState(0);
  const [offsetX, setOffsetX] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const maxOffset = Math.max(0, contentWidth - viewportWidth);
  const showLeftFade = maxOffset > 0.5 && offsetX > 0.5;
  const showRightFade = maxOffset > 0.5 && offsetX < maxOffset - 0.5;

  return (
    <View
      onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
      style={styles.tableFrame}
      testID="markdown-table-frame"
    >
      <ScrollView
        contentContainerStyle={styles.tableScrollContent}
        horizontal
        onContentSizeChange={(value) => setContentWidth(value)}
        onScroll={(event) => setOffsetX(event.nativeEvent.contentOffset.x)}
        scrollEventThrottle={16}
        showsHorizontalScrollIndicator={false}
        style={styles.tableScroll}
        testID="markdown-table-scroll"
      >
        <View style={[styles.tableShadow, { width: width + 2 }]}>
          <View style={styles.table}>{children}</View>
        </View>
      </ScrollView>
      {showLeftFade ? (
        <View pointerEvents="none" style={styles.tableLeftFade} testID="markdown-table-left-fade">
          <Svg height="100%" width="100%">
            <Defs>
              <LinearGradient id="markdown-table-left-fade" x1="0" x2="100%" y1="0" y2="0">
                <Stop offset={0} stopColor={fadeColor} stopOpacity={0.96} />
                <Stop offset={1} stopColor={fadeColor} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect fill="url(#markdown-table-left-fade)" height="100%" width="100%" />
          </Svg>
        </View>
      ) : null}
      {showRightFade ? (
        <View pointerEvents="none" style={styles.tableRightFade} testID="markdown-table-right-fade">
          <Svg height="100%" width="100%">
            <Defs>
              <LinearGradient id="markdown-table-right-fade" x1="0" x2="100%" y1="0" y2="0">
                <Stop offset={0} stopColor={fadeColor} stopOpacity={0} />
                <Stop offset={1} stopColor={fadeColor} stopOpacity={0.96} />
              </LinearGradient>
            </Defs>
            <Rect fill="url(#markdown-table-right-fade)" height="100%" width="100%" />
          </Svg>
        </View>
      ) : null}
    </View>
  );
}

/**
 * Normalize protocol text before parsing. HTML safety is enforced by the
 * MarkdownIt configuration instead of a tag-shaped regex, which could corrupt
 * ordinary text such as generic type parameters.
 */
export function sanitizeMarkdown(markdown: string) {
  return markdown.replace(/\r\n?/g, '\n').replace(/\0/g, '\uFFFD');
}

export function hasUnclosedMarkdownFence(markdown: string) {
  let open: { marker: '`' | '~'; length: number } | undefined;
  for (const line of markdown.split('\n')) {
    if (open) {
      const closing = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (closing && closing[1][0] === open.marker && closing[1].length >= open.length) open = undefined;
      continue;
    }
    const opening = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!opening) continue;
    const marker = opening[1][0] as '`' | '~';
    // CommonMark does not allow backticks in the info string of a backtick fence.
    if (marker === '`' && opening[2].includes('`')) continue;
    open = { marker, length: opening[1].length };
  }
  return open !== undefined;
}

type MarkdownToken = {
  attrGet(name: string): string | null;
  block?: boolean;
  children?: MarkdownToken[] | null;
  content?: string;
  level?: number;
  map?: [number, number] | null;
  nesting?: number;
  type: string;
};

export function markdownImageBlocks(markdown: string) {
  if (!markdown.includes('![')) return undefined;
  const source = sanitizeMarkdown(markdown);
  const environment: { references?: unknown } = {};
  const tokens = markdownParser.parse(source, environment) as MarkdownToken[];
  const blocks: { source: string; images: boolean }[] = [];
  const lines = source.split('\n');
  let start = 0;
  let topLevel: MarkdownToken | undefined;
  for (const token of tokens) {
    if (token.level === 0 && token.map) topLevel = token;
    if (!token.children?.some((child) => child.type === 'image' && markdownImagePath(child.attrGet('src') ?? ''))) continue;
    if (!topLevel?.map || environment.references) return [{ source, images: true }];
    const [first, end] = topLevel.map;
    if (first < start) continue;
    const text = lines.slice(start, first).join('\n').trimEnd();
    if (text) blocks.push({ source: text, images: false });
    blocks.push({ source: lines.slice(first, end).join('\n'), images: true });
    start = end;
  }
  if (!blocks.length) return undefined;
  const tail = lines.slice(start).join('\n');
  if (tail.trim()) blocks.push({ source: tail, images: false });
  return blocks;
}

type MarkdownInlineSlot = { start: number; end: number };
type MarkdownInlineSlotRenderer = { ranges: readonly MarkdownInlineSlot[]; render(index: number): ReactNode };

function prepareInlineSlots(source: string, slots: readonly MarkdownInlineSlot[]) {
  if (!slots.length) return undefined;
  const original = markdownParser.render(sanitizeMarkdown(source));
  let nonce = 0;
  while (source.includes(`\uE000${nonce}:`) || original.includes(`\uE000${nonce}:`)) nonce += 1;
  const prefix = `\uE000${nonce}:`;
  const pattern = new RegExp(`${prefix}(\\d+)\uE001`, 'g');
  let offset = 0;
  let marked = '';
  const labels: string[] = [];
  for (const { start, end } of slots) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < offset || end <= start || end > source.length) return undefined;
    marked += source.slice(offset, start) + `${prefix}${labels.length}\uE001`;
    labels.push(markdownParser.utils.escapeHtml(sanitizeMarkdown(source.slice(start, end))));
    offset = end;
  }
  marked = sanitizeMarkdown(marked + source.slice(offset));
  const tokens = markdownParser.parse(marked, {}) as MarkdownToken[];
  const eligible = new Set<string>();
  for (const token of tokens) {
    let linkDepth = 0;
    for (const child of token.children ?? []) {
      if (child.type === 'link_open') linkDepth += 1;
      else if (child.type === 'link_close') linkDepth -= 1;
      else if (child.type === 'text' && !linkDepth) {
        for (const match of (child.content ?? '').matchAll(pattern)) eligible.add(match[1]);
      }
    }
  }
  if (eligible.size !== labels.length) return undefined;
  const markedHtml: string = markdownParser.render(marked);
  const restored = markedHtml.replace(pattern, (match, index: string) => labels[Number(index)] ?? match);
  if (restored !== original) return undefined;
  return { pattern, source: marked };
}

export function markdownPlainText(markdown: string) {
  const output: string[] = [];
  const visit = (tokens: readonly MarkdownToken[]) => {
    for (const token of tokens) {
      if (token.children?.length) visit(token.children);
      else if (['text', 'code_inline', 'code_block', 'fence'].includes(token.type) && token.content) output.push(token.content);
      if (['softbreak', 'hardbreak', 'paragraph_close', 'heading_close', 'list_item_close'].includes(token.type)) output.push('\n');
    }
  };
  visit(markdownParser.parse(sanitizeMarkdown(markdown), {}) as MarkdownToken[]);
  return output.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function streamingMarkdownStableCutoff(markdown: string) {
  const tokens = markdownParser.parse(markdown, {}) as MarkdownToken[];
  const starts = tokens
    .filter((token) => token.block && token.level === 0 && token.map && token.nesting !== -1)
    .map((token) => token.map![0])
    .filter((line, index, lines) => index === 0 || line !== lines[index - 1]);
  if (starts.length < 2) return 0;
  const cutoffLine = starts.at(-1)!;
  let cutoff = 0;
  for (let line = 0; line < cutoffLine; line += 1) {
    const newline = markdown.indexOf('\n', cutoff);
    if (newline < 0) return 0;
    cutoff = newline + 1;
  }
  // Reference definitions are document-scoped and can change the meaning of
  // earlier bracket syntax. Keep such content in the mutable tail.
  return markdown.slice(0, cutoff).includes('[') ? 0 : cutoff;
}

type StreamingMarkdownBlock = { id: number; source: string };
type StreamingBlockState = {
  nextId: number;
  source: string;
  stable: StreamingMarkdownBlock[];
  tail: StreamingMarkdownBlock;
};

export function advanceStreamingMarkdownBlocks(previous: StreamingBlockState, source: string): StreamingBlockState {
  if (!source.startsWith(previous.source)) return {
    nextId: previous.nextId + 1,
    source,
    stable: [],
    tail: { id: previous.nextId, source },
  };
  let tail = previous.tail.source + source.slice(previous.source.length);
  const cutoff = streamingMarkdownStableCutoff(tail);
  if (!cutoff) return { ...previous, source, tail: { ...previous.tail, source: tail } };
  const stable = [...previous.stable, { ...previous.tail, source: tail.slice(0, cutoff) }];
  tail = tail.slice(cutoff);
  return {
    nextId: previous.nextId + 1,
    source,
    stable,
    tail: { id: previous.nextId, source: tail },
  };
}

class StreamingMarkdownBlockAccumulator {
  private value: StreamingBlockState = {
    nextId: 1,
    source: '',
    stable: [],
    tail: { id: 0, source: '' },
  };

  constructor(readonly streamKey?: string) {}

  advance(source: string) {
    this.value = advanceStreamingMarkdownBlocks(this.value, source);
    return this.value;
  }
}

export function SafeMarkdown({
  children,
  compact = false,
  inlineSlots,
  nativeSelectable: allowNativeSelectable = true,
  onOpenBuiltinBrowser,
  onOpenFile,
  streamKey,
  streaming = false,
  trimEnd = false,
}: {
  children: string;
  compact?: boolean;
  inlineSlots?: MarkdownInlineSlotRenderer;
  nativeSelectable?: boolean;
  onOpenBuiltinBrowser?(url: string): void | Promise<void>;
  onOpenFile?(href: string): void | Promise<void>;
  streamKey?: string;
  streaming?: boolean;
  trimEnd?: boolean;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const styles = useMemo(() => markdownStyles(colors, compact), [colors, compact]);
  const RuntimeImage = useContext(MarkdownImageContext);
  const preparedSlots = useMemo(() => !streaming && inlineSlots ? prepareInlineSlots(children, inlineSlots.ranges) : undefined, [children, inlineSlots, streaming]);
  const source = preparedSlots?.source ?? sanitizeMarkdown(children);
  const paced = useStreamingMarkdown(source, streaming, streamKey);
  const playing = streaming || paced.visible !== source;
  const revealEnabled = playing && paced.revealEnabled;
  const reducedMotion = useReduceMotion(playing && Boolean(streamKey));
  // UITextView cannot host Animated.Text nodes. Keep the animated RN text tree
  // while authoritative output is changing (or the local reveal is catching
  // up), then switch the settled block to the native selectable text tree.
  const nativeSelectable = allowNativeSelectable && !preparedSlots && Platform.OS === 'ios' && !playing;
  const blockAccumulator = useMemo(() => new StreamingMarkdownBlockAccumulator(streamKey), [streamKey]);
  const blocks = playing
    ? blockAccumulator.advance(paced.visible)
    : undefined;
  const sources: StreamingMarkdownBlock[] = blocks
    ? [...blocks.stable, blocks.tail]
    : [{ id: 0, source: paced.visible }];
  const deferFinalCodeHighlight = playing && hasUnclosedMarkdownFence(blocks?.tail.source ?? paced.visible);
  const [linkMenu, setLinkMenu] = useState<{ anchor: FloatingMenuAnchor; url: string }>();
  // The map is intentionally replaced when the authoritative stream identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const textStreamState = useMemo(() => new Map<string, string>(), [streamKey]);
  const openLinkMenu = useCallback((raw: string, event: GestureResponderEvent) => {
    const target = mobileMarkdownLinkTarget(raw);
    if (!target) return;
    const { pageX, pageY, target: reactTag } = event.nativeEvent as typeof event.nativeEvent & { target?: number };
    if (Number.isFinite(pageX) && Number.isFinite(pageY)) {
      setLinkMenu({ anchor: { height: 0, point: { x: pageX, y: pageY }, width: 0, x: pageX, y: pageY }, url: raw });
      return;
    }
    const showFallback = () => {
      const { height, width } = Dimensions.get('window');
      setLinkMenu({ anchor: { height: 0, width: 0, x: width / 2, y: height / 2 }, url: raw });
    };
    // iOS UITextView long-press events only expose the native target. Measure
    // that text fragment so the menu still anchors to the pressed link.
    if (typeof reactTag === 'number' && reactTag > 0 && typeof UIManager.measureInWindow === 'function') {
      UIManager.measureInWindow(reactTag, (x, y, width, height) => {
        if ([x, y, width, height].every(Number.isFinite)) setLinkMenu({ anchor: { height, width, x, y }, url: raw });
        else showFallback();
      });
    } else {
      showFallback();
    }
  }, []);
  const rules = useMemo(() => {
    const base = createRules(revealEnabled, reducedMotion, trimEnd, deferFinalCodeHighlight, nativeSelectable, openLinkMenu, t('sessions.linkActions.hint'), colors.background, streamKey, textStreamState);
    base.image = (node, children, parents, ruleStyles, ...args) => {
      const source = node.attributes.src ?? '';
      const path = markdownImagePath(source);
      if (path && RuntimeImage && parents[0]?.type === 'paragraph') {
        return <RuntimeImage key={node.key} name={node.content || path.split('/').pop() || path} path={path} />;
      }
      if (/^(?:https?:\/\/|data:image\/(?:png|gif|jpeg);base64,)/.test(source)) return renderRules.image(node, children, parents, ruleStyles, ...args);
      return <Text key={node.key} style={styles.text}>{node.content}</Text>;
    };
    if (!inlineSlots || !preparedSlots) return base;
    const renderText: RenderRules[string] = (node, children, parents, styles, ...args) => {
      const parts = node.content.split(preparedSlots.pattern);
      if (parts.length === 1) return base.text(node, children, parents, styles, ...args);
      return <Text key={node.key}>{parts.map((part, index) => index % 2 ? inlineSlots.render(Number(part)) : part)}</Text>;
    };
    return { ...base, text: renderText };
  }, [RuntimeImage, colors.background, deferFinalCodeHighlight, inlineSlots, nativeSelectable, openLinkMenu, preparedSlots, reducedMotion, revealEnabled, streamKey, styles, t, textStreamState, trimEnd]);
  const renderer = useMemo(() => new AstRenderer(
    { ...renderRules, ...rules },
    styles,
    {
      defaultImageHandler: null,
      onLinkPress: (raw) => {
        const target = mobileMarkdownLinkTarget(raw);
        if (target?.kind === 'file' && onOpenFile) void onOpenFile(raw);
        else if (target?.kind === 'web') void openSystemLink(target.url);
        return false;
      },
    },
  ), [onOpenFile, rules, styles]);
  return (
    <View style={styles.root}>
      {sources.map((block, index) => (
        <MarkdownChunk
          first={index === 0}
          key={block.id}
          last={index === sources.length - 1}
          renderer={renderer}
          source={block.source}
          treeKey={`block:${block.id}`}
        />
      ))}
      {linkMenu ? <MarkdownLinkMenu
        anchor={linkMenu.anchor}
        onDismiss={() => setLinkMenu(undefined)}
        onOpenBuiltinBrowser={onOpenBuiltinBrowser}
        onOpenFile={onOpenFile}
        url={linkMenu.url}
      /> : null}
    </View>
  );
}

const MarkdownChunk = memo(function MarkdownChunk({
  first,
  last,
  renderer,
  source,
  treeKey,
}: {
  first: boolean;
  last: boolean;
  renderer: AstRenderer;
  source: string;
  treeKey: string;
}) {
  const renderTree = useMemo(() => function StableMarkdownTree(nodes: ASTNode[]) {
    stabilizeAstKeys(nodes, treeKey, first, last);
    return <>{nodes.map((node) => renderer.renderNode(node, []))}</>;
  }, [first, last, renderer, treeKey]);
  return <Markdown markdownit={markdownParser} renderer={renderTree}>{source}</Markdown>;
});

type SafeMarkdownStyles = ReturnType<typeof markdownStyles>;
type SafeRenderRule = (node: ASTNode, children: ReactNode[], parentNodes: ASTNode[], styles: SafeMarkdownStyles, ...args: unknown[]) => ReactNode;

export const CHARACTER_FADE_MS = 240;
type RevealSegment = { id: number; opacity: Animated.Value; text: string };
type RevealState = { pending: RevealSegment[]; settled: string };

export function initialStreamingText(content: string, animate: boolean, persisted?: string) {
  return persisted && content.startsWith(persisted) ? persisted : animate ? '' : content;
}

export function StreamingMarkdownText({
  animate,
  content,
  nativeSelectable = false,
  sharedState,
  stateKey,
}: {
  animate: boolean;
  content: string;
  nativeSelectable?: boolean;
  sharedState?: Map<string, string>;
  stateKey?: string;
}) {
  const initialPersisted = stateKey ? sharedState?.get(stateKey) : undefined;
  const [state, setState] = useState<RevealState>({
    pending: [],
    settled: initialStreamingText(content, animate, initialPersisted),
  });
  const stateRef = useRef(state);
  const animations = useRef(new Map<number, Animated.CompositeAnimation>());
  const completedSegments = useRef(new Set<number>());
  const settleFrame = useRef<number | undefined>(undefined);
  const renderedContent = useRef(state.settled);
  const nextId = useRef(0);
  const activeStateKey = useRef(stateKey);

  const publish = useCallback((next: RevealState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const stopPending = useCallback(() => {
    for (const animation of animations.current.values()) animation.stop();
    animations.current.clear();
    completedSegments.current.clear();
    if (settleFrame.current !== undefined) cancelAnimationFrame(settleFrame.current);
    settleFrame.current = undefined;
  }, []);

  const flushSettled = useCallback(() => {
    settleFrame.current = undefined;
    const current = stateRef.current;
    let settled = current.settled;
    let settledCount = 0;
    while (
      settledCount < current.pending.length
      && completedSegments.current.has(current.pending[settledCount].id)
    ) {
      const segment = current.pending[settledCount];
      completedSegments.current.delete(segment.id);
      settled += segment.text;
      settledCount += 1;
    }
    if (settledCount) publish({ settled, pending: current.pending.slice(settledCount) });
  }, [publish]);

  const settle = useCallback((id: number) => {
    animations.current.delete(id);
    completedSegments.current.add(id);
    if (settleFrame.current === undefined) settleFrame.current = requestAnimationFrame(flushSettled);
  }, [flushSettled]);

  useEffect(() => {
    let current = stateRef.current;
    if (activeStateKey.current !== stateKey) {
      stopPending();
      activeStateKey.current = stateKey;
      const persisted = stateKey ? sharedState?.get(stateKey) : undefined;
      current = {
        pending: [],
        settled: initialStreamingText(content, animate, persisted),
      };
      renderedContent.current = current.settled;
      publish(current);
    }
    const rendered = renderedContent.current;
    if (!animate) {
      stopPending();
      if (rendered !== content || current.pending.length) {
        renderedContent.current = content;
        publish({ pending: [], settled: content });
      }
      if (stateKey) sharedState?.set(stateKey, content);
      return;
    }
    if (!content.startsWith(rendered)) {
      stopPending();
      renderedContent.current = content;
      publish({ pending: [], settled: content });
      if (stateKey) sharedState?.set(stateKey, content);
      return;
    }

    const addition = content.slice(rendered.length);
    if (!addition) {
      if (stateKey) sharedState?.set(stateKey, content);
      return;
    }
    const segments = splitGraphemes(addition).map((text) => ({
      id: ++nextId.current,
      opacity: new Animated.Value(0),
      text,
    }));
    renderedContent.current += addition;
    publish({ ...current, pending: [...current.pending, ...segments] });
    for (const segment of segments) {
      const animation = Animated.timing(segment.opacity, {
        duration: CHARACTER_FADE_MS,
        easing: Easing.out(Easing.ease),
        isInteraction: false,
        toValue: 1,
        // Nested React Native Text renders as virtual text. Its opacity is a
        // text attribute, so the native view driver cannot update the glyphs
        // reliably across platforms; keep this animation on the JS driver.
        useNativeDriver: false,
      });
      animations.current.set(segment.id, animation);
      animation.start(({ finished }) => {
        if (finished) settle(segment.id);
        else animations.current.delete(segment.id);
      });
    }
    if (stateKey) sharedState?.set(stateKey, content);
  }, [animate, content, publish, settle, sharedState, stateKey, stopPending]);

  useEffect(() => () => stopPending(), [stopPending]);

  // RNUITextView only converts strings that are direct children of one of its
  // own text components. Returning a fragment here leaves the settled string
  // and Animated.Text nodes behind this composite component, so iOS measures
  // the Markdown block but never adds those glyphs to the native attributed
  // string. Keep every streamed fragment inside the library's child boundary.
  // Animated.Text is not an RNUITextView child node, so iOS shows pending
  // graphemes immediately; the existing fade remains available on Android.
  if (nativeSelectable) return (
    <SelectableText testID="markdown-streaming-native-text">
      {state.settled + state.pending.map((segment) => segment.text).join('')}
    </SelectableText>
  );
  return <>{state.settled}{state.pending.map((segment) => (
    <Animated.Text key={segment.id} style={{ opacity: segment.opacity }}>{segment.text}</Animated.Text>
  ))}</>;
}

function useReduceMotion(active: boolean) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setEnabled(value);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setEnabled);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, [active]);
  return active && enabled;
}

function stabilizeAstKeys(
  nodes: ASTNode[],
  parentPath = 'root',
  markFirst = true,
  markLast = true,
  topLevel = true,
  mutableTail = markLast,
) {
  nodes.forEach((node, index) => {
    node.key = `${parentPath}.${index}:${node.type}`;
    node.attributes.__safeMutableTail = mutableTail ? 'true' : 'false';
    if (topLevel) {
      node.attributes.__safeTopLevelFirst = markFirst && index === 0 ? 'true' : 'false';
      node.attributes.__safeTopLevelLast = markLast && index === nodes.length - 1 ? 'true' : 'false';
    }
    stabilizeAstKeys(node.children, node.key, false, false, false, mutableTail);
  });
}

function createRules(
  revealEnabled: boolean,
  reducedMotion: boolean,
  trimEnd: boolean,
  deferFinalCodeHighlight: boolean,
  nativeSelectable: boolean,
  onLinkLongPress: (raw: string, event: GestureResponderEvent) => void,
  linkAccessibilityHint: string,
  tableFadeColor: string,
  streamKey?: string,
  textStreamState?: Map<string, string>,
): RenderRules {
  const rules: Record<string, SafeRenderRule> = {
    ...createFlowRules(nativeSelectable, onLinkLongPress, linkAccessibilityHint, tableFadeColor),
    code_block: (node, children, parentNodes, styles) => renderCodeBlock(
      node,
      children,
      parentNodes,
      styles,
      deferFinalCodeHighlight && node.attributes.__safeMutableTail === 'true',
    ),
    fence: (node, children, parentNodes, styles) => renderCodeBlock(
      node,
      children,
      parentNodes,
      styles,
      deferFinalCodeHighlight && node.attributes.__safeMutableTail === 'true',
    ),
    text: (node, _children, parentNodes) => (
      <MarkdownText key={node.key} nativeSelectable={nativeSelectable}>
        <StreamingMarkdownText
          animate={shouldAnimateMarkdownText(revealEnabled, reducedMotion, parentNodes.map((parent) => parent.type))}
          content={node.content}
          nativeSelectable={nativeSelectable}
          sharedState={textStreamState}
          stateKey={streamKey ? `${streamKey}:${node.key}` : undefined}
        />
      </MarkdownText>
    ),
  };
  rules.paragraph = (node, children, _parentNodes, styles) => renderParagraph(node, children, styles, nativeSelectable, trimEnd);
  return rules as unknown as RenderRules;
}

export function shouldAnimateMarkdownText(revealEnabled: boolean, reducedMotion: boolean, parentTypes: readonly string[]) {
  return revealEnabled && !reducedMotion && !parentTypes.some((type) => ['table', 'thead', 'tbody', 'tr', 'th', 'td'].includes(type));
}

type MarkdownTextProps = ComponentProps<typeof Text> & { nativeSelectable: boolean };

function MarkdownText({ nativeSelectable, ...props }: MarkdownTextProps) {
  if (nativeSelectable) return <SelectableText {...props} selectable uiTextView />;
  return <Text {...props} selectable />;
}

function createFlowRules(nativeSelectable: boolean, onLinkLongPress: (raw: string, event: GestureResponderEvent) => void, linkAccessibilityHint: string, tableFadeColor: string): Record<string, SafeRenderRule> {
  return {
  heading1: (node, children, parentNodes, styles) => renderHeading(node, children, parentNodes, styles, 'heading1'),
  heading2: (node, children, parentNodes, styles) => renderHeading(node, children, parentNodes, styles, 'heading2'),
  heading3: (node, children, parentNodes, styles) => renderHeading(node, children, parentNodes, styles, 'heading3'),
  heading4: (node, children, parentNodes, styles) => renderHeading(node, children, parentNodes, styles, 'heading4'),
  heading5: (node, children, parentNodes, styles) => renderHeading(node, children, parentNodes, styles, 'heading5'),
  heading6: (node, children, parentNodes, styles) => renderHeading(node, children, parentNodes, styles, 'heading6'),
  textgroup: (node, children, _parentNodes, styles) => (
    <MarkdownText key={node.key} nativeSelectable={nativeSelectable} style={styles.text}>{children}</MarkdownText>
  ),
  inline: (node, children) => <MarkdownText key={node.key} nativeSelectable={nativeSelectable}>{children}</MarkdownText>,
  span: (node, children) => <MarkdownText key={node.key} nativeSelectable={nativeSelectable}>{children}</MarkdownText>,
  strong: (node, children, _parentNodes, styles) => (
    <MarkdownText key={node.key} nativeSelectable={nativeSelectable} style={styles.strong}>{children}</MarkdownText>
  ),
  s: (node, children, _parentNodes, styles) => (
    <MarkdownText key={node.key} nativeSelectable={nativeSelectable} style={styles.strikethrough}>{children}</MarkdownText>
  ),
  em: (node, children, _parentNodes, styles) => (
    <MarkdownText key={node.key} nativeSelectable={nativeSelectable} style={styles.em}>{children}</MarkdownText>
  ),
  u: (node, children) => <MarkdownText key={node.key} nativeSelectable={nativeSelectable}>{children}</MarkdownText>,
  link: (node, children, _parentNodes, styles, onLinkPress) => (
    <MarkdownText
      accessibilityHint={linkAccessibilityHint}
      accessibilityRole="link"
      key={node.key}
      nativeSelectable={nativeSelectable}
      onLongPress={(event) => onLinkLongPress(node.attributes.href, event)}
      onPress={() => (onLinkPress as ((raw: string) => boolean | void) | undefined)?.(node.attributes.href)}
      style={styles.link}
    >
      {children}
    </MarkdownText>
  ),
  hardbreak: (node) => <MarkdownText key={node.key} nativeSelectable={nativeSelectable}>{'\n'}</MarkdownText>,
  softbreak: (node) => <MarkdownText key={node.key} nativeSelectable={nativeSelectable}>{'\n'}</MarkdownText>,
  code_inline: (node, children, parentNodes, styles) => renderInlineCode(node, children, parentNodes, styles, nativeSelectable),
  code_block: (node, children, parentNodes, styles) => renderCodeBlock(node, children, parentNodes, styles),
  fence: (node, children, parentNodes, styles) => renderCodeBlock(node, children, parentNodes, styles),
  table: (node, children, _parentNodes, styles) => {
    const width = markdownTableWidth(markdownTableColumnCount(node));
    return (
      <MarkdownTableScroll fadeColor={tableFadeColor} key={node.key} styles={styles} width={width}>
        {children}
      </MarkdownTableScroll>
    );
  },
  tr: (node, children, parentNodes, styles) => {
    const parent = parentNodes[0];
    const isBodyRow = parent?.type === 'tbody';
    const isLastRow = parent?.children.at(-1)?.key === node.key;
    return <View key={node.key} style={[styles.tr, isBodyRow && node.index % 2 === 1 && styles.tableStripeRow, isLastRow && styles.tableLastRow]}>{children}</View>;
  },
  th: (node, children, parentNodes, styles) => renderTableCell(node, children, parentNodes, styles, true),
  td: (node, children, parentNodes, styles) => renderTableCell(node, children, parentNodes, styles, false),
  list_item: (node, children, parentNodes, styles) => {
    const bulletList = parentNodes.find((parent) => parent.type === 'bullet_list');
    if (bulletList) return (
      <View key={node.key} style={styles.list_item}>
        <Text accessible={false} style={styles.bullet_list_icon}>{'\u2022'}</Text>
        <View style={styles.bullet_list_content} testID="markdown-list-item-content">{children}</View>
      </View>
    );
    const orderedList = parentNodes.find((parent) => parent.type === 'ordered_list');
    if (orderedList) {
      const start = Number.parseInt(orderedList.attributes.start ?? '1', 10) || 1;
      return (
        <View key={node.key} style={styles.list_item}>
          <Text style={styles.ordered_list_icon}>{start + node.index}{node.markup}</Text>
          <View style={styles.ordered_list_content} testID="markdown-list-item-content">{children}</View>
        </View>
      );
    }
    return <View key={node.key} style={styles.list_item}>{children}</View>;
  },
  };
}

function renderInlineCode(
  node: ASTNode,
  _children: ReactNode[],
  _parentNodes: ASTNode[],
  styles: SafeMarkdownStyles,
  nativeSelectable: boolean,
) {
  return <MarkdownText key={node.key} nativeSelectable={nativeSelectable} style={styles.codeInlineText} testID="markdown-inline-code">{node.content}</MarkdownText>;
}

type HighlightNode = ReturnType<typeof codeHighlighter.highlight>['children'][number];

function renderCodeBlock(
  node: ASTNode,
  _children: ReactNode[],
  _parentNodes: ASTNode[],
  styles: SafeMarkdownStyles,
  deferHighlight = false,
) {
  const content = typeof node.content === 'string' ? node.content.replace(/\n$/, '') : '';
  const language = String((node as typeof node & { sourceInfo?: unknown }).sourceInfo ?? '').trim().split(/\s+/, 1)[0].toLowerCase();
  return <MarkdownCodeBlock content={content} deferHighlight={deferHighlight} key={node.key} language={language} styles={styles} />;
}

function MarkdownCodeBlock({ content, deferHighlight, language, styles }: { content: string; deferHighlight: boolean; language: string; styles: SafeMarkdownStyles }) {
  const { t } = useI18n();
  const [copiedContent, setCopiedContent] = useState<string>();
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copied = copiedContent === content;
  // A horizontal ScrollView needs an explicit cross-axis size inside a
  // virtualized list. Include the current accessibility font scale so the
  // explicit height never clips enlarged code text. It must also opt out of
  // vertical flex growth, otherwise its content height can leak into the
  // surrounding message bubble.
  const blockHeight = Math.ceil(
    Math.max(1, content.split('\n').length) * mobileWebMetric(14 * 1.55) * PixelRatio.getFontScale()
      + mobileWebMetric(12) * 2,
  );
  const highlighted = useMemo(() => {
    if (deferHighlight || !language || !codeHighlighter.registered(language)) return undefined;
    try {
      return codeHighlighter.highlight(language, content, { prefix: 'hljs-' }).children;
    } catch {
      return undefined;
    }
  }, [content, deferHighlight, language]);
  useEffect(() => {
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);
  const copyCode = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(content);
    } catch {
      return;
    }
    setCopiedContent(content);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopiedContent(undefined), 1600);
  }, [content]);
  const copyLabel = copied ? t('sessions.codeCopied') : t('sessions.copyCode');
  return (
    <View style={styles.codeBlockContainer}>
      <View style={styles.codeBlockToolbar} testID="markdown-code-toolbar">
        <Text numberOfLines={1} style={styles.codeBlockLanguage}>{language || t('sessions.plainText')}</Text>
        <Pressable accessibilityLabel={copyLabel} accessibilityRole="button" hitSlop={6} onPress={() => void copyCode()} style={({ pressed }) => [styles.codeBlockCopy, pressed && styles.codeBlockCopyPressed]} testID="markdown-code-copy">
          {copied ? <Check color={styles.codeBlockCopyText.color} size={mobileWebMetric(14)} /> : <Copy color={styles.codeBlockCopyText.color} size={mobileWebMetric(14)} />}
          <Text style={styles.codeBlockCopyText}>{copyLabel}</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.codeBlockScrollContent} horizontal showsHorizontalScrollIndicator={false} style={[styles.codeBlockScroll, { height: blockHeight }]} testID="markdown-code-scroll">
        <SelectableText selectable style={styles.codeBlockText} uiTextView>
          {highlighted ? highlighted.map((child, index) => renderHighlightNode(child, `code:${index}`, styles)) : content}
        </SelectableText>
      </ScrollView>
    </View>
  );
}

function renderHighlightNode(
  node: HighlightNode,
  key: string,
  styles: SafeMarkdownStyles,
): React.ReactNode {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return null;
  const classNames = Array.isArray(node.properties.className) ? node.properties.className.filter((value): value is string => typeof value === 'string') : [];
  return (
    <SelectableText key={key} style={highlightTokenStyles(classNames, styles)}>
      {node.children.map((child, index) => renderHighlightNode(child, `${key}:${index}`, styles))}
    </SelectableText>
  );
}

function highlightTokenStyles(classNames: string[], styles: SafeMarkdownStyles) {
  const result: TextStyle[] = [];
  for (const className of classNames) {
    const scope = className.replace(/^hljs-/, '');
    if (['comment', 'quote', 'meta'].includes(scope)) result.push(styles.syntaxComment);
    else if (['keyword', 'selector-tag', 'doctag', 'deletion'].includes(scope)) result.push(styles.syntaxKeyword);
    else if (['string', 'regexp', 'addition', 'attribute'].includes(scope)) result.push(styles.syntaxString);
    else if (['number', 'literal', 'symbol', 'bullet'].includes(scope)) result.push(styles.syntaxNumber);
    else if (['title', 'section', 'selector-id', 'selector-class'].includes(scope)) result.push(styles.syntaxTitle);
    else if (['built_in', 'type', 'class'].includes(scope)) result.push(styles.syntaxType);
    else if (scope === 'emphasis') result.push(styles.syntaxEmphasis);
    else if (scope === 'strong') result.push(styles.syntaxStrong);
  }
  return result;
}

function renderTableCell(
  node: ASTNode,
  children: ReactNode[],
  parentNodes: ASTNode[],
  styles: SafeMarkdownStyles,
  header: boolean,
) {
  const parent = parentNodes[0];
  const isLastColumn = parent?.children.at(-1)?.key === node.key;
  return (
    <View key={node.key} style={[header ? styles.th : styles.td, node.index === 0 && styles.tableFirstColumn, isLastColumn && styles.tableLastColumn]}>
      {header ? <View pointerEvents="none" style={styles.thGradient} /> : null}
      {header ? <Text style={styles.thText}>{children}</Text> : <Text style={styles.tdText}>{children}</Text>}
    </View>
  );
}

function renderParagraph(node: ASTNode, children: ReactNode[], styles: SafeMarkdownStyles, nativeSelectable: boolean, trimEnd: boolean) {
  const flush = trimEnd && node.attributes.__safeTopLevelLast === 'true';
  if (node.children.some((child) => child.type === 'image')) {
    return <View key={node.key} style={[styles.imageParagraph, flush && styles.flushEnd]}>{children}</View>;
  }
  return <MarkdownText key={node.key} nativeSelectable={nativeSelectable} style={[styles.paragraph, flush && styles.flushEnd]} testID="markdown-selectable-text">{children}</MarkdownText>;
}

function renderHeading(
  node: ASTNode,
  children: ReactNode[],
  _parentNodes: ASTNode[],
  styles: SafeMarkdownStyles,
  styleName: 'heading1' | 'heading2' | 'heading3' | 'heading4' | 'heading5' | 'heading6',
) {
  const isFirstTopLevelNode = node.attributes.__safeTopLevelFirst === 'true';
  return <View key={node.key} style={[styles[styleName], isFirstTopLevelNode && styles.flushStart]}>{children}</View>;
}

function markdownStyles(colors: MobileThemeColors, compact: boolean) {
  const codeFont = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
  const bodySize = compact ? 13 : 16;
  const bodyLineHeight = compact ? 20 : SAFE_MARKDOWN_BODY_LINE_HEIGHT;
  const heading1Size = compact ? 17 : mobileWebMetric(14 * 1.65);
  const heading2Size = compact ? 16 : mobileWebMetric(14 * 1.4);
  const heading3Size = compact ? 15 : mobileWebMetric(14 * 1.2);
  const heading4Size = compact ? 16 : mobileWebMetric(14 * 1.08);
  const heading5Size = compact ? 15 : mobileWebType.body;
  const inlineCodeSize = compact ? 13 : mobileWebMetric(14 * 0.9);
  return StyleSheet.create({
    root: { alignSelf: 'stretch', minWidth: 0, width: '100%' },
    body: { color: colors.text, fontSize: bodySize, lineHeight: bodyLineHeight },
    text: { color: colors.text, fontSize: bodySize, lineHeight: bodyLineHeight },
    textgroup: { color: colors.text },
    paragraph: { color: colors.text, fontSize: bodySize, lineHeight: bodyLineHeight, marginBottom: compact ? 4 : mobileWebMetric(14 * 0.6), marginTop: 0 },
    flushStart: { marginTop: 0 },
    flushEnd: { marginBottom: 0 },
    heading1: { color: colors.text, flexDirection: 'row', fontSize: heading1Size, fontWeight: '700', lineHeight: compact ? 22 : Math.ceil(heading1Size * 1.25), marginBottom: compact ? 5 : mobileWebMetric(14 * 0.45), marginTop: compact ? 8 : mobileWebMetric(14) },
    heading2: { color: colors.text, flexDirection: 'row', fontSize: heading2Size, fontWeight: '700', lineHeight: compact ? 21 : Math.ceil(heading2Size * 1.25), marginBottom: compact ? 5 : mobileWebMetric(14 * 0.45), marginTop: compact ? 8 : mobileWebMetric(14) },
    heading3: { color: colors.text, flexDirection: 'row', fontSize: heading3Size, fontWeight: '700', lineHeight: compact ? 20 : Math.ceil(heading3Size * 1.25), marginBottom: compact ? 5 : mobileWebMetric(14 * 0.45), marginTop: compact ? 8 : mobileWebMetric(14) },
    heading4: { color: colors.text, flexDirection: 'row', fontSize: heading4Size, fontWeight: '700', lineHeight: compact ? 23 : Math.ceil(heading4Size * 1.25), marginBottom: compact ? 7 : mobileWebMetric(14 * 0.45), marginTop: compact ? 15 : mobileWebMetric(14) },
    heading5: { color: colors.text, flexDirection: 'row', fontSize: heading5Size, fontWeight: '700', lineHeight: compact ? 23 : Math.ceil(heading5Size * 1.25), marginBottom: compact ? 7 : mobileWebMetric(14 * 0.45), marginTop: compact ? 15 : mobileWebMetric(14) },
    heading6: { color: colors.textMuted, flexDirection: 'row', fontSize: heading5Size, fontWeight: '700', lineHeight: compact ? 23 : Math.ceil(heading5Size * 1.25), marginBottom: compact ? 7 : mobileWebMetric(14 * 0.45), marginTop: compact ? 15 : mobileWebMetric(14) },
    strong: { fontWeight: '700' },
    em: { fontStyle: 'italic' },
    s: { textDecorationLine: 'line-through' },
    strikethrough: { textDecorationLine: 'line-through' },
    link: { color: colors.primary, textDecorationLine: 'underline' },
    blocklink: { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth },
    blockquote: { borderLeftColor: colors.border, borderLeftWidth: 3, marginBottom: mobileWebMetric(10), marginLeft: 0, paddingHorizontal: mobileWebMetric(12), paddingVertical: mobileWebMetric(6) },
    list: { marginBottom: compact ? 4 : mobileWebMetric(14 * 0.6) },
    list_item: { alignItems: 'flex-start', flexDirection: 'row', justifyContent: 'flex-start', marginBottom: mobileWebMetric(3) },
    bullet_list_icon: { color: colors.text, fontSize: bodySize, lineHeight: bodyLineHeight, marginLeft: mobileWebMetric(2), marginRight: mobileWebMetric(9) },
    bullet_list_content: { flex: 0, flexShrink: 1 },
    ordered_list_icon: { color: colors.text, fontSize: bodySize, lineHeight: bodyLineHeight, marginLeft: 0, marginRight: mobileWebMetric(9) },
    ordered_list_content: { flex: 0, flexShrink: 1 },
    code_inline: {},
    codeInline: {},
    codeInlineText: { color: colors.syntaxNumber, fontFamily: codeFont, fontSize: inlineCodeSize, lineHeight: bodyLineHeight },
    code_block: {},
    fence: {},
    codeBlockContainer: { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: 7, borderWidth: StyleSheet.hairlineWidth, marginBottom: mobileWebMetric(14 * 0.75), overflow: 'hidden' },
    codeBlockToolbar: { alignItems: 'center', borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', justifyContent: 'space-between', minHeight: mobileWebMetric(34), paddingLeft: mobileWebMetric(12), paddingRight: mobileWebMetric(10) },
    codeBlockLanguage: { color: colors.textMuted, flexShrink: 1, fontSize: mobileWebType.small, lineHeight: mobileWebMetric(16), marginRight: mobileWebMetric(12) },
    codeBlockCopy: { alignItems: 'center', borderRadius: mobileWebMetric(5), flexDirection: 'row', gap: mobileWebMetric(5), minHeight: mobileWebMetric(28), paddingHorizontal: mobileWebMetric(6) },
    codeBlockCopyPressed: { backgroundColor: colors.surfaceHover },
    codeBlockCopyText: { color: colors.textMuted, fontSize: mobileWebType.small, lineHeight: mobileWebMetric(16) },
    codeBlockScroll: { flexGrow: 0, flexShrink: 0 },
    codeBlockScrollContent: { paddingHorizontal: mobileWebMetric(14), paddingVertical: mobileWebMetric(12) },
    codeBlockText: { color: colors.text, fontFamily: codeFont, fontSize: inlineCodeSize, lineHeight: mobileWebMetric(14 * 1.55) },
    syntaxComment: { color: colors.syntaxComment, fontStyle: 'italic' },
    syntaxKeyword: { color: colors.syntaxKeyword, fontWeight: '600' },
    syntaxString: { color: colors.syntaxString },
    syntaxNumber: { color: colors.syntaxNumber },
    syntaxTitle: { color: colors.syntaxTitle, fontWeight: '600' },
    syntaxType: { color: colors.syntaxType },
    syntaxEmphasis: { fontStyle: 'italic' },
    syntaxStrong: { fontWeight: '700' },
    pre: { marginBottom: mobileWebMetric(14 * 0.75) },
    hr: { backgroundColor: colors.border, height: StyleSheet.hairlineWidth, marginBottom: mobileWebMetric(14), marginTop: mobileWebMetric(6) },
    tableFrame: { alignSelf: 'stretch', flexGrow: 0, flexShrink: 0, marginBottom: mobileWebMetric(10), maxWidth: '100%', width: '100%' },
    tableScroll: { alignSelf: 'stretch', flexGrow: 0, flexShrink: 0, width: '100%' },
    tableScrollContent: { alignItems: 'flex-start', flexGrow: 0, padding: 4 },
    tableLeftFade: { bottom: 0, left: 0, position: 'absolute', top: 0, width: TABLE_FADE_WIDTH },
    tableRightFade: { bottom: 0, position: 'absolute', right: 0, top: 0, width: TABLE_FADE_WIDTH },
    tableShadow: { alignSelf: 'flex-start', borderRadius: 9, backgroundColor: colors.tableBackground, elevation: 1, shadowColor: '#000000', shadowOffset: { height: 1, width: 0 }, shadowOpacity: 0.12, shadowRadius: 3 },
    table: { alignSelf: 'stretch', backgroundColor: colors.tableBackground, borderColor: colors.tableBorder, borderRadius: 9, borderWidth: 1, overflow: 'hidden' },
    thead: { backgroundColor: colors.tableHeaderBackground },
    tbody: {},
    th: { backgroundColor: colors.tableHeaderBackground, borderRightColor: colors.tableBorder, borderRightWidth: 1, paddingHorizontal: mobileWebMetric(11), paddingVertical: mobileWebMetric(8), width: TABLE_COLUMN_WIDTH },
    thGradient: { backgroundColor: colors.tableBackground, bottom: 0, left: 0, opacity: 0.22, position: 'absolute', right: 0, top: '50%' },
    thText: { color: colors.tableText, fontSize: bodySize, fontWeight: '700', lineHeight: bodyLineHeight },
    tdText: { color: colors.tableText, fontSize: bodySize, lineHeight: bodyLineHeight },
    tr: { borderBottomColor: colors.tableBorder, borderBottomWidth: 1, flexDirection: 'row' },
    td: { borderRightColor: colors.tableBorder, borderRightWidth: 1, paddingHorizontal: mobileWebMetric(11), paddingVertical: mobileWebMetric(8), width: TABLE_COLUMN_WIDTH },
    tableFirstColumn: { width: TABLE_FIRST_COLUMN_WIDTH },
    tableLastColumn: { borderRightWidth: 0 },
    tableLastRow: { borderBottomWidth: 0 },
    tableStripeRow: { backgroundColor: colors.tableStripe },
    imageParagraph: { alignSelf: 'stretch', marginBottom: compact ? 4 : mobileWebMetric(14 * 0.6), gap: 6 },
    image: { borderRadius: 8, width: '100%', height: 200, resizeMode: 'contain' },
    hardbreak: { height: 1, width: '100%' },
    softbreak: {},
    inline: {},
    span: {},
  });
}
