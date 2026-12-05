import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

type SessionDisclosureContextValue = {
  expanded: ReadonlySet<string>;
  toggle(key: string): void;
};

const EMPTY_EXPANDED = new Set<string>();
const SessionDisclosureContext = createContext<SessionDisclosureContextValue | undefined>(undefined);

export function SessionDisclosureProvider({ children, scope }: { children: ReactNode; scope: string }) {
  const [state, setState] = useState<{ expanded: ReadonlySet<string>; scope: string }>(() => ({ expanded: EMPTY_EXPANDED, scope }));
  const expanded = state.scope === scope ? state.expanded : EMPTY_EXPANDED;
  const toggle = useCallback((key: string) => {
    setState((current) => {
      const next = new Set(current.scope === scope ? current.expanded : EMPTY_EXPANDED);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { expanded: next, scope };
    });
  }, [scope]);
  const value = useMemo(() => ({ expanded, toggle }), [expanded, toggle]);
  return <SessionDisclosureContext.Provider value={value}>{children}</SessionDisclosureContext.Provider>;
}

export function useSessionDisclosure(key: string) {
  const context = useContext(SessionDisclosureContext);
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = context ? context.expanded.has(key) : localExpanded;
  const toggle = useCallback(() => {
    if (context) context.toggle(key);
    else setLocalExpanded((value) => !value);
  }, [context, key]);
  return [expanded, toggle] as const;
}
