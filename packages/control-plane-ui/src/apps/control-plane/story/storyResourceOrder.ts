export type StoryResourceDropPlacement = "before" | "after";
export type StoryResourceDropTarget = { key: string; placement: StoryResourceDropPlacement };

export function storyResourceDropTargetAt(targets: readonly { key: string; midpoint: number }[], clientX: number): StoryResourceDropTarget | undefined {
  const target = targets.find((candidate) => clientX < candidate.midpoint);
  if (target) return { key: target.key, placement: "before" };
  const last = targets.at(-1);
  return last ? { key: last.key, placement: "after" } : undefined;
}

export function reorderStoryResourceKeys(order: string[], sourceKey: string, targetKey: string, placement: StoryResourceDropPlacement) {
  const sourceIndex = order.indexOf(sourceKey);
  const targetIndex = order.indexOf(targetKey);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return order;
  const next = [...order];
  next.splice(sourceIndex, 1);
  const insertionIndex = next.indexOf(targetKey) + (placement === "after" ? 1 : 0);
  next.splice(insertionIndex, 0, sourceKey);
  return next.some((key, index) => key !== order[index]) ? next : order;
}

export type FavoriteRowBounds = { key: string; top: number; bottom: number; left: number; width: number };

function favoriteVisualRows(rows: readonly FavoriteRowBounds[]) {
  const visualRows: FavoriteRowBounds[][] = [];
  for (const row of [...rows].sort((left, right) => left.top - right.top || left.left - right.left)) {
    const current = visualRows.at(-1);
    if (!current || row.top >= Math.max(...current.map((item) => item.bottom))) visualRows.push([row]);
    else current.push(row);
  }
  return visualRows;
}

export function previewFavoriteOrder(rows: readonly FavoriteRowBounds[], sourceKey: string, pointer: { x: number; y: number }) {
  const visualRows = favoriteVisualRows(rows);
  if (visualRows.some((row) => row.length > 1)) {
    const targetRow = visualRows.find((row) => row.some((item) => pointer.y <= item.bottom));
    const target = targetRow?.find((row) => pointer.x <= row.left + row.width) ?? targetRow?.at(-1);
    if (target) {
      const order = rows.map((row) => row.key);
      const sourceIndex = order.indexOf(sourceKey);
      const targetIndex = order.indexOf(target.key);
      const placement = sourceIndex < targetIndex ? "after" : "before";
      return reorderStoryResourceKeys(order, sourceKey, target.key, placement);
    }
  }

  const others = rows.filter((row) => row.key !== sourceKey);
  const otherVisualRows = favoriteVisualRows(others);
  const targetRow = otherVisualRows.find((row) => row.some((item) => pointer.y <= item.bottom));
  const keys = others.map((row) => row.key);
  let before: FavoriteRowBounds | undefined;
  if (targetRow?.length === 1) {
    const row = targetRow[0];
    if (pointer.y < row.top + (row.bottom - row.top) / 2) before = row;
  } else {
    before = targetRow?.find((row) => pointer.x < row.left + row.width / 2);
  }
  const last = targetRow?.at(-1);
  const index = !targetRow ? keys.length : before ? keys.indexOf(before.key) : keys.indexOf(last!.key) + 1;
  return [...keys.slice(0, index), sourceKey, ...keys.slice(index)];
}
