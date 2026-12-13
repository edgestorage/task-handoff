type Span = [number, number];
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

export function wordChanges(before: string, after: string): [Span[], Span[]] {
  const spans: [Span[], Span[]] = [[], []];
  if (before === after || before.length + after.length > 4096) return spans;
  const left = Array.from(segmenter.segment(before));
  const right = Array.from(segmenter.segment(after));
  // Bound the token alignment per visible pair, including generated or minified code.
  if (left.length * right.length > 16384) return spans;
  const lengths = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let old = left.length - 1; old >= 0; old--) {
    for (let next = right.length - 1; next >= 0; next--) {
      lengths[old][next] = left[old].segment === right[next].segment ? 1 + lengths[old + 1][next + 1] : Math.max(lengths[old + 1][next], lengths[old][next + 1]);
    }
  }
  let old = 0;
  let next = 0;
  while (old < left.length || next < right.length) {
    if (left[old]?.segment === right[next]?.segment) { old++; next++; continue; }
    const remove = next === right.length || (old < left.length && lengths[old + 1][next] >= lengths[old][next + 1]);
    const token = remove ? left[old++] : right[next++];
    const side = spans[remove ? 0 : 1];
    const previous = side.at(-1);
    if (previous?.[1] === token.index) previous[1] += token.segment.length;
    else side.push([token.index, token.index + token.segment.length]);
  }
  return spans;
}

export function markWords(html: string, spans: Span[], owner: Document) {
  if (!spans.length) return html;
  const template = owner.createElement("template");
  template.innerHTML = html;
  const walker = owner.createTreeWalker(template.content, 4);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  let offset = 0;
  for (const node of nodes) {
    const length = node.length;
    for (let index = spans.length - 1; index >= 0; index--) {
      const start = Math.max(0, spans[index][0] - offset);
      const end = Math.min(length, spans[index][1] - offset);
      if (end <= start) continue;
      const range = owner.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      range.surroundContents(owner.createElement("mark"));
    }
    offset += length;
  }
  return template.innerHTML;
}
