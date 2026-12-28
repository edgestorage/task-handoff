export function orderedResourceTabs<Tab>(tabs: readonly Tab[], order: readonly string[], keyOf: (tab: Tab) => string) {
  const remaining = new Map(tabs.map((tab) => [keyOf(tab), tab]));
  const ordered: Tab[] = [];
  for (const key of order) {
    const tab = remaining.get(key);
    if (tab === undefined) continue;
    ordered.push(tab);
    remaining.delete(key);
  }
  return [...ordered, ...remaining.values()];
}

export function resolveResourceTabKey(
  current: string | undefined,
  previousOrder: readonly string[],
  nextOrder: readonly string[],
  opener?: string,
) {
  if (!current) return nextOrder[0] || "";
  const available = new Set(nextOrder);
  if (available.has(current)) return current;
  if (opener && available.has(opener)) return opener;
  const index = previousOrder.indexOf(current);
  if (index < 0) return nextOrder[0] || "";
  return previousOrder.slice(index + 1).find((key) => available.has(key)) || nextOrder.at(-1) || "";
}

export class TabOpeners {
  private readonly targets = new Map<string, string>();

  remember(key: string, previous: string | undefined) {
    if (previous && previous !== key) this.targets.set(key, previous);
  }

  get(key: string | undefined) {
    return key === undefined ? undefined : this.targets.get(key);
  }

  forget(key: string) {
    this.targets.delete(key);
  }

  prune(order: readonly string[]) {
    const available = new Set(order);
    for (const [key, target] of this.targets) {
      if ((key && !available.has(key)) || !available.has(target)) this.targets.delete(key);
    }
  }

  replace(previous: string, next: string) {
    this.remember(next, this.get(previous));
    this.forget(previous);
    for (const [key, target] of this.targets) {
      if (target === previous) this.targets.set(key, next);
    }
  }
}
