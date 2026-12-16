import { useCallback, useSyncExternalStore } from 'react';

import { ExpoFileValueStore } from '../platform/file-storage';
import { createPersistedPreferenceStore } from '../platform/persisted-preferences';

type SessionSubAgentDisclosurePreferences = {
  expandedByScope: Record<string, boolean>;
};

const STORAGE_VERSION = 1;
const MAX_PERSISTED_SCOPES = 200;
let fileStorage: ExpoFileValueStore | undefined;

const storage = {
  get(key: string) {
    return (fileStorage ??= new ExpoFileValueStore()).get(key);
  },
  set(key: string, value: string) {
    return (fileStorage ??= new ExpoFileValueStore()).set(key, value);
  },
};

const store = createPersistedPreferenceStore<SessionSubAgentDisclosurePreferences>({
  defaults: { expandedByScope: {} },
  parse: parseSessionSubAgentDisclosurePreferences,
  storage,
  storageKey: 'task-handoff.mobile.ai-session-sub-agents-expanded',
  version: STORAGE_VERSION,
});

export function sessionSubAgentDisclosureScope(instanceId: string, sessionId: string) {
  return JSON.stringify([instanceId, sessionId]);
}

export function parseSessionSubAgentDisclosurePreferences(
  raw: string | null | undefined,
): SessionSubAgentDisclosurePreferences | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as { expandedByScope?: unknown; version?: unknown };
    if (value.version !== STORAGE_VERSION || !value.expandedByScope || typeof value.expandedByScope !== 'object' || Array.isArray(value.expandedByScope)) {
      return undefined;
    }
    const expandedByScope = Object.fromEntries(Object.entries(value.expandedByScope)
      .filter((entry): entry is [string, boolean] => {
        if (typeof entry[1] !== 'boolean') return false;
        try {
          const scope = JSON.parse(entry[0]);
          return Array.isArray(scope) && scope.length === 2 && scope.every((id) => typeof id === 'string');
        } catch {
          return false;
        }
      })
      .slice(-MAX_PERSISTED_SCOPES));
    return { expandedByScope };
  } catch {
    return undefined;
  }
}

function setPersistedExpanded(instanceId: string, sessionId: string, expanded: boolean) {
  const scope = sessionSubAgentDisclosureScope(instanceId, sessionId);
  const { [scope]: _previous, ...others } = store.get().expandedByScope;
  store.update({
    expandedByScope: Object.fromEntries([...Object.entries(others), [scope, expanded]].slice(-MAX_PERSISTED_SCOPES)),
  });
}

export function useSessionSubAgentDisclosure(instanceId: string, sessionId: string) {
  const scope = sessionSubAgentDisclosureScope(instanceId, sessionId);
  const getSnapshot = useCallback(() => store.get().expandedByScope[scope], [scope]);
  const persisted = useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
  const setExpanded = useCallback((expanded: boolean) => {
    setPersistedExpanded(instanceId, sessionId, expanded);
  }, [instanceId, sessionId]);
  return [persisted, setExpanded] as const;
}
