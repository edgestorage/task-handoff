import { highlightSource } from "@task-handoff/web-theme/markdown";

export function renderSourceLines(target: HTMLElement, content: string, language: string) {
  const document = target.ownerDocument;
  const source = document.createElement("template");
  source.innerHTML = highlightSource(content, language);
  const rows = document.createDocumentFragment();
  let count = 0;

  function createRow() {
    const row = document.createElement("span");
    row.dataset.line = String(++count);
    const text = document.createElement("span");
    row.append(text);
    rows.append(row);
    return text;
  }

  let output = createRow();
  const tokens: Node[] = [];
  function openToken(node: Node) {
    const token = node.cloneNode(false) as HTMLElement;
    output.append(token);
    output = token;
  }

  function appendChildren(parent: Node) {
    for (const node of Array.from(parent.childNodes)) {
      const text = node.textContent ?? "";
      if (!text.includes("\n")) {
        output.append(node);
      } else if (node.nodeType === node.ELEMENT_NODE) {
        tokens.push(node);
        openToken(node);
        appendChildren(node);
        tokens.pop();
        output = output.parentElement!;
      } else {
        for (const [index, part] of text.split("\n").entries()) {
          if (index > 0) {
            output = createRow();
            tokens.forEach(openToken);
          }
          if (part) output.append(part);
        }
      }
    }
  }

  appendChildren(source.content);
  target.replaceChildren(rows);
  return count;
}

export function topSourceRow(source: HTMLElement, scrollTop: number) {
  const rows = source.children;
  let start = 0;
  let end = rows.length;
  while (start + 1 < end) {
    const middle = Math.floor((start + end) / 2);
    if ((rows[middle] as HTMLElement).offsetTop <= scrollTop) start = middle;
    else end = middle;
  }
  return rows[start] as HTMLElement | undefined;
}
