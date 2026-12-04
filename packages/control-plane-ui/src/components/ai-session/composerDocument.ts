import { Fragment, type Node, type Schema } from "@tiptap/pm/model";
import { reconcileMentionBindings, type AiSessionMentionBinding } from "./mentions.ts";

export function composerFragment(schema: Schema, value: string, bindings: AiSessionMentionBinding[] = []) {
  const nodes: Node[] = [];
  const appendText = (text: string) => {
    text.split(/\r\n?|\n/).forEach((line, index) => {
      if (index) nodes.push(schema.nodes.hardBreak!.create());
      if (line) nodes.push(schema.text(line));
    });
  };
  let offset = 0;
  for (const binding of reconcileMentionBindings(value, bindings)) {
    appendText(value.slice(offset, binding.start));
    nodes.push(schema.nodes.aiSessionMention!.create({
      id: binding.id,
      token: binding.token,
      reference: binding.reference,
      ...(binding.preview ? { preview: binding.preview } : {}),
    }));
    offset = binding.end;
  }
  appendText(value.slice(offset));
  return Fragment.fromArray(nodes);
}

function nodeText(node: Node): string {
  if (node.isText) return node.text || "";
  return node.type.name === "aiSessionMention" ? node.attrs.token : "\n";
}

export function composerDraft(doc: Node, position?: number) {
  let value = "";
  let cursor = position === undefined ? undefined : 0;
  const bindings: AiSessionMentionBinding[] = [];
  doc.firstChild?.forEach((node, offset) => {
    const start = value.length;
    const text = nodeText(node);
    value += text;
    if (node.type.name === "aiSessionMention") {
      bindings.push({
        id: node.attrs.id,
        token: text,
        reference: node.attrs.reference,
        start,
        end: value.length,
        ...(node.attrs.preview ? { preview: node.attrs.preview } : {}),
      });
    }
    if (position !== undefined && position > offset + 1) {
      cursor = start + (node.isText ? Math.min(text.length, position - offset - 1) : text.length);
    }
  });
  return { value, bindings, cursor };
}

export function composerPosition(doc: Node, offset: number) {
  let position = 1;
  let textOffset = 0;
  for (const node of doc.firstChild?.children || []) {
    const length = nodeText(node).length;
    if (offset === textOffset) return position;
    if (offset < textOffset + length) return node.isText && offset > textOffset ? position + offset - textOffset : undefined;
    textOffset += length;
    position += node.nodeSize;
  }
  return offset === textOffset ? position : undefined;
}
