import assert from "node:assert/strict";
import test from "node:test";
import { previewFavoriteOrder, reorderStoryResourceKeys, storyResourceDropTargetAt } from "../src/apps/control-plane/story/storyResourceOrder.ts";

test("Story resource tab ordering can advance and return across the same target", () => {
  const order = ["first", "second", "third"];

  assert.deepEqual(reorderStoryResourceKeys(order, "second", "third", "after"), ["first", "third", "second"]);
  assert.equal(reorderStoryResourceKeys(order, "second", "third", "before"), order);
  assert.deepEqual(reorderStoryResourceKeys(order, "third", "second", "before"), ["first", "third", "second"]);
  assert.equal(reorderStoryResourceKeys(order, "third", "second", "after"), order);
  assert.equal(reorderStoryResourceKeys(order, "missing", "third", "after"), order);
  assert.equal(reorderStoryResourceKeys(order, "second", "second", "after"), order);
});

test("Story resource drop target changes side when the pointer returns across a tab midpoint", () => {
  const targets = [{ key: "first", midpoint: 50 }, { key: "third", midpoint: 150 }];

  assert.deepEqual(storyResourceDropTargetAt(targets, 160), { key: "third", placement: "after" });
  assert.deepEqual(storyResourceDropTargetAt(targets, 140), { key: "third", placement: "before" });
  assert.deepEqual(storyResourceDropTargetAt(targets, 40), { key: "first", placement: "before" });
  assert.equal(storyResourceDropTargetAt([], 100), undefined);
});

test("favorite drag previews the new grid order as the pointer moves", () => {
  const row = (key, left, top = 0) => ({ key, top, bottom: top + 34, left, width: 160 });
  const rows = [row("a", 0), row("b", 168), row("c", 336), row("d", 0, 42), row("e", 168, 42)];

  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 330, y: 10 }), ["b", "c", "a", "d", "e"]);
  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 330, y: 80 }), ["b", "c", "d", "e", "a"]);
  assert.deepEqual(previewFavoriteOrder(rows, "e", { x: 10, y: 50 }), ["a", "b", "c", "e", "d"]);
  assert.deepEqual(previewFavoriteOrder(rows, "c", { x: 340, y: 10 }), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(previewFavoriteOrder([row("only", 0)], "only", { x: 10, y: 10 }), ["only"]);
});

test("two-column favorite drags target the whole hovered cell", () => {
  const row = (key, left, top = 0) => ({ key, top, bottom: top + 34, left, width: 160 });
  const rows = [row("a", 0), row("b", 168), row("c", 0, 42), row("d", 168, 42)];

  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 10, y: 59 }), ["b", "c", "a", "d"]);
  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 169, y: 59 }), ["b", "c", "d", "a"]);
  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 327, y: 59 }), ["b", "c", "d", "a"]);
  assert.deepEqual(previewFavoriteOrder(rows, "d", { x: 10, y: 10 }), ["d", "a", "b", "c"]);
});

test("single-column favorite drags use the target row's vertical midpoint", () => {
  const row = (key, top) => ({ key, top, bottom: top + 34, left: 0, width: 291 });
  const rows = [row("a", 0), row("b", 42), row("c", 84)];

  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 8, y: 50 }), ["a", "b", "c"]);
  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 8, y: 74 }), ["b", "a", "c"]);
  assert.deepEqual(previewFavoriteOrder(rows, "a", { x: 8, y: 116 }), ["b", "c", "a"]);
  assert.deepEqual(previewFavoriteOrder(rows, "c", { x: 8, y: 50 }), ["a", "c", "b"]);
  assert.deepEqual(previewFavoriteOrder(rows, "c", { x: 8, y: 74 }), ["a", "b", "c"]);
});

test("favorite drag previews stay stable when the pointer does not move", () => {
  const row = (key, left, top = 0) => ({ key, top, bottom: top + 34, left, width: 160 });
  const rows = [row("a", 0), row("b", 168), row("c", 0, 42), row("d", 168, 42)];
  const pointer = { x: 168, y: 59 };
  const first = previewFavoriteOrder(rows, "a", pointer);

  for (let event = 0; event < 60; event += 1) {
    assert.deepEqual(previewFavoriteOrder(rows, "a", pointer), first);
  }
});
