import { createContext, useContext, useState, useSyncExternalStore, type ComponentProps } from 'react';
import { SectionList, View } from 'react-native';
import type { RepositoryChangeEntry } from '@task-handoff/protocol/repository';

import { reviewChangeKey } from './repositoryChangePresentation';

const scrollStep = 160;
const prefetchDistance = 320;
const maxRequests = 3;
type Frame = { top: number; height: number };
type Read = { run(): Promise<void>; distance(): number };

export class ReviewViewport {
  private viewport = { top: 0, height: 640 };
  private listeners = new Set<() => void>();
  private waiting = new Set<Read>();
  private running = 0;
  readonly heights = new WeakMap<RepositoryChangeEntry, number>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = () => this.viewport;

  update(top: number, height: number) {
    const offset = Math.floor(Math.max(0, top) / scrollStep) * scrollStep;
    if (height <= 0 || (this.viewport.top === offset && this.viewport.height === height)) return;
    this.viewport = { top: offset, height };
    this.listeners.forEach((listener) => listener());
  }

  enqueue(read: Read) {
    this.waiting.add(read);
    queueMicrotask(this.drain);
    return () => { this.waiting.delete(read); };
  }

  private drain = () => {
    while (this.running < maxRequests && this.waiting.size) {
      const next = Array.from(this.waiting).reduce((best, read) => read.distance() < best.distance() ? read : best);
      this.waiting.delete(next);
      this.running += 1;
      void next.run().finally(() => {
        this.running -= 1;
        this.drain();
      });
    }
  };
}

const CellFrame = createContext<Frame | undefined>(undefined);
type CellProps = ComponentProps<NonNullable<ComponentProps<typeof SectionList<RepositoryChangeEntry>>['CellRendererComponent']>>;

export function ReviewCell({ children, item, onFocusCapture, onLayout, style }: CellProps) {
  const [frame, setFrame] = useState<Frame>();
  if (!('path' in item)) return <View {...{ onFocusCapture, onLayout, style }}>{children}</View>;
  return <View {...{ onFocusCapture, style }} testID={`repository-change-cell-${reviewChangeKey(item)}`}
    onLayout={(event) => {
      const { y: top, height } = event.nativeEvent.layout;
      setFrame((previous) => previous?.top === top && previous.height === height ? previous : { top, height });
      onLayout?.(event);
    }}>
    <CellFrame.Provider value={frame}>{children}</CellFrame.Provider>
  </View>;
}

export function useDiffWindow(viewport: ReviewViewport) {
  const frame = useContext(CellFrame);
  const { top, height } = useSyncExternalStore(viewport.subscribe, viewport.snapshot);
  if (!frame) return undefined;
  const start = top - frame.top;
  const end = start + height + scrollStep;
  const distance = Math.max(0, -end, start - frame.height);
  if (distance > prefetchDistance) return undefined;
  return { start: start - scrollStep, end: end + scrollStep, distance };
}
