import {
  defaultTreeAdapter,
  html,
  parse,
  serialize,
  type DefaultTreeAdapterTypes,
} from "parse5";
import { createThMiniAppNavigationGuardScript } from "@task-handoff/th-mini-app-protocol";

function attributeValue(element: DefaultTreeAdapterTypes.Element, name: string) {
  return element.attrs.find((attribute) => attribute.name.toLowerCase() === name)?.value;
}

function visitElements(node: DefaultTreeAdapterTypes.Node, visit: (element: DefaultTreeAdapterTypes.Element) => void) {
  if (defaultTreeAdapter.isElementNode(node)) visit(node);
  const children = defaultTreeAdapter.getChildNodes(node as DefaultTreeAdapterTypes.ParentNode);
  if (!children) return;
  for (const child of [...children]) {
    visitElements(child, visit);
  }
}

function createInlineScript(source: string) {
  const script = defaultTreeAdapter.createElement("script", html.NS.HTML, []);
  defaultTreeAdapter.appendChild(script, defaultTreeAdapter.createTextNode(source));
  return script;
}

function findFirstElement(document: DefaultTreeAdapterTypes.Document, tagName: string) {
  let found: DefaultTreeAdapterTypes.Element | undefined;
  visitElements(document, (element) => {
    if (!found && element.tagName.toLowerCase() === tagName) found = element;
  });
  return found;
}

function insertScriptsAtHeadStart(head: DefaultTreeAdapterTypes.Element, sources: string[]) {
  for (const source of [...sources].reverse()) {
    const script = createInlineScript(source);
    const firstChild = defaultTreeAdapter.getFirstChild(head);
    if (firstChild) defaultTreeAdapter.insertBefore(head, script, firstChild);
    else defaultTreeAdapter.appendChild(head, script);
  }
}

/**
 * Produces the single host-owned entry document. Package markup is parsed only
 * to remove navigation/CSP overrides and prepend host scripts. Resource URLs and
 * script/style source bytes are never rewritten.
 */
export function createThMiniAppEntryDocument(source: string, options: { bridgeScript?: string } = {}) {
  const document = parse(source);
  visitElements(document, (element) => {
    const tagName = element.tagName.toLowerCase();
    const httpEquiv = tagName === "meta" ? attributeValue(element, "http-equiv")?.toLowerCase() : undefined;
    if (tagName === "base" || httpEquiv === "content-security-policy" || httpEquiv === "refresh") {
      defaultTreeAdapter.detachNode(element);
    }
  });

  const head = findFirstElement(document, "head");
  if (!head) throw new Error("The th-mini-app entry document has no head element.");
  insertScriptsAtHeadStart(head, [
    createThMiniAppNavigationGuardScript(),
    ...(options.bridgeScript ? [options.bridgeScript] : []),
  ]);
  return serialize(document);
}

export function createThMiniAppEntryDocumentCsp(runtimeRootUrl: string) {
  const source = new URL(runtimeRootUrl);
  source.hash = "";
  source.search = "";
  const runtimeSource = source.toString();
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    "base-uri 'none'",
    `script-src ${runtimeSource} data: blob: 'unsafe-inline'`,
    `style-src ${runtimeSource} data: blob: 'unsafe-inline'`,
    `img-src ${runtimeSource} data: blob:`,
    `font-src ${runtimeSource} data: blob:`,
    `media-src ${runtimeSource} data: blob:`,
    `connect-src ${runtimeSource}`,
    `worker-src ${runtimeSource} blob:`,
    "child-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
  ].join("; ");
}
