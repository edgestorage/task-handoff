import { createContext, type ComponentType } from 'react';

import { markdownFileLinkPath } from './markdown-link-target';

export type MarkdownImageProps = { path: string; name: string };
export const MarkdownImageContext = createContext<ComponentType<MarkdownImageProps> | undefined>(undefined);

export function markdownImagePath(source: string) {
  const raw = source.trim();
  const path = /^[a-z]:[\\/]/i.test(raw) ? raw.split(/[?#]/, 1)[0] : markdownFileLinkPath(raw);
  if (!path || path.startsWith('//')) return undefined;
  try {
    return /^file:/i.test(raw) ? path : decodeURIComponent(path);
  } catch {
    return path;
  }
}
