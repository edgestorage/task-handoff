import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';

import { splitGraphemes } from './graphemes';

export const MarkdownPlaybackContext = createContext(true);

const MIN_CHARS_PER_SECOND = 30;
const MAX_CHARS_PER_SECOND = 240;
const TARGET_LATENCY_MS = 240;
const CATCH_UP_LATENCY_MS = 160;
const CATCH_UP_THRESHOLD = 48;
const MAX_COMMIT_FPS = 30;
const MAX_CHARS_PER_COMMIT = 12;
const COMMIT_INTERVAL_MS = Math.ceil(1000 / MAX_COMMIT_FPS);
function streamingCommitSize(backlog: number) {
  if (backlog <= 0) return 0;
  const targetBuffer = MIN_CHARS_PER_SECOND * (TARGET_LATENCY_MS / 1000);
  const catchUpBuffer = Math.max(CATCH_UP_THRESHOLD, MAX_CHARS_PER_SECOND * (CATCH_UP_LATENCY_MS / 1000));
  const pressure = Math.max(0, Math.min(1, (backlog - targetBuffer) / (catchUpBuffer - targetBuffer)));
  const charsPerSecond = MIN_CHARS_PER_SECOND + ((MAX_CHARS_PER_SECOND - MIN_CHARS_PER_SECOND) * pressure);
  return Math.min(MAX_CHARS_PER_COMMIT, Math.max(1, Math.ceil(charsPerSecond / MAX_COMMIT_FPS)));
}

export function nextStreamingMarkdownCommit(visible: string, target: string) {
  if (!target.startsWith(visible)) return target;
  const remaining = target.slice(visible.length);
  if (!remaining) return visible;
  const graphemes = splitGraphemes(remaining);
  return visible + graphemes.slice(0, streamingCommitSize(graphemes.length)).join('');
}

export function useStreamingMarkdown(source: string, streaming: boolean, sourceKey?: string) {
  const active = useContext(MarkdownPlaybackContext);
  const wasActiveRef = useRef(active);
  const [visible, setVisible] = useState(source);
  const [revealEnabled, setRevealEnabled] = useState(false);
  const visibleRef = useRef(source);
  const sourceRef = useRef(source);
  const sourceKeyRef = useRef<string | undefined>(undefined);
  const wasStreamingRef = useRef(streaming);
  const graphemeQueueRef = useRef<string[]>([]);
  const graphemeCursorRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    timerRef.current = undefined;
  }, []);

  const publish = useCallback((next: string) => {
    visibleRef.current = next;
    setVisible(next);
  }, []);

  const rebuildQueue = useCallback((target: string) => {
    const remaining = target.startsWith(visibleRef.current)
      ? target.slice(visibleRef.current.length)
      : '';
    graphemeQueueRef.current = splitGraphemes(remaining);
    graphemeCursorRef.current = 0;
  }, []);

  const schedule = useCallback(function scheduleNext() {
    if (
      timerRef.current !== undefined
      || graphemeCursorRef.current >= graphemeQueueRef.current.length
    ) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      const backlog = graphemeQueueRef.current.length - graphemeCursorRef.current;
      const nextCursor = graphemeCursorRef.current + streamingCommitSize(backlog);
      const addition = graphemeQueueRef.current
        .slice(graphemeCursorRef.current, nextCursor)
        .join('');
      graphemeCursorRef.current = nextCursor;
      const next = visibleRef.current + addition;
      publish(next);
      scheduleNext();
    }, COMMIT_INTERVAL_MS);
  }, [publish]);

  useLayoutEffect(() => {
    const keyChanged = sourceKeyRef.current !== sourceKey;
    const wasActive = wasActiveRef.current;
    const previousSource = sourceRef.current;
    const wasStreaming = wasStreamingRef.current;
    wasActiveRef.current = active;
    sourceKeyRef.current = sourceKey;
    sourceRef.current = source;
    wasStreamingRef.current = streaming;

    if (!active || !wasActive || keyChanged || !wasStreaming
      || !source.startsWith(previousSource) || !source.startsWith(visibleRef.current)
      || source.length - visibleRef.current.length > (streaming ? 120 : 48)) {
      stopTimer();
      graphemeQueueRef.current = [];
      graphemeCursorRef.current = 0;
      setRevealEnabled(false);
      publish(source);
      return;
    }

    setRevealEnabled(true);
    rebuildQueue(source);
    schedule();
  }, [active, publish, rebuildQueue, schedule, source, sourceKey, stopTimer, streaming]);

  useLayoutEffect(() => stopTimer, [stopTimer]);

  return { revealEnabled: active && Boolean(sourceKey) && revealEnabled, visible };
}
