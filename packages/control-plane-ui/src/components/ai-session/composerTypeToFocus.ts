export type ComposerTypeToFocusTarget = {
  element: () => HTMLElement | undefined;
  canFocus: () => boolean;
  focus: () => void;
  insertText: (text: string) => void;
};

const TEXT_ENTRY_SELECTOR = [
  "input",
  "textarea",
  "select",
  "iframe",
  "webview",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  "[data-composer-type-to-focus='ignore']",
].join(",");
const OPEN_OVERLAY_SELECTOR = [
  "[role='dialog'][data-state='open']",
  "[role='alertdialog'][data-state='open']",
  "[role='menu'][data-state='open']",
  "[role='listbox'][data-state='open']",
].join(",");

const targets: ComposerTypeToFocusTarget[] = [];
let listening = false;

function isTextEntry(node: Element | null) {
  if (!node) return false;
  if (node instanceof HTMLElement && node.isContentEditable) return true;
  return Boolean(node.closest?.(TEXT_ENTRY_SELECTOR));
}

function isVisible(element: HTMLElement) {
  if (!element.isConnected) return false;
  const checkVisibility = (element as HTMLElement & {
    checkVisibility?: (options?: { checkVisibilityCSS?: boolean }) => boolean;
  }).checkVisibility;
  if (typeof checkVisibility === "function") {
    return checkVisibility.call(element, { checkVisibilityCSS: true });
  }
  if (element.getClientRects().length === 0) return false;
  const style = getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden";
}

function isInsideForeignOverlay(element: HTMLElement) {
  for (const overlay of document.querySelectorAll(OPEN_OVERLAY_SELECTOR)) {
    if (!overlay.contains(element)) return true;
  }
  return false;
}

function activeTarget() {
  for (let index = targets.length - 1; index >= 0; index -= 1) {
    const target = targets[index];
    if (!target.canFocus()) continue;
    const element = target.element();
    if (!element || !isVisible(element)) continue;
    if (element.closest("[inert]")) continue;
    return target;
  }
  return undefined;
}

function handleTypeToFocusKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.metaKey) return;
  const altGraph = event.getModifierState?.("AltGraph") ?? false;
  if ((event.ctrlKey || event.altKey) && !altGraph) return;
  const composingStart = event.key === "Process" || event.key === "Unidentified" || event.keyCode === 229;
  if (!composingStart && event.key.length !== 1) return;
  const active = document.activeElement;
  if (isTextEntry(active) || isTextEntry(event.target instanceof Element ? event.target : null)) return;
  const target = activeTarget();
  if (!target) return;
  const element = target.element();
  if (!element || isInsideForeignOverlay(element)) return;
  if (composingStart) {
    target.focus();
    return;
  }
  event.preventDefault();
  target.insertText(event.key);
}

export function registerComposerTypeToFocus(target: ComposerTypeToFocusTarget) {
  targets.push(target);
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("keydown", handleTypeToFocusKeydown, true);
    listening = true;
  }
  return () => {
    const index = targets.indexOf(target);
    if (index >= 0) targets.splice(index, 1);
    if (listening && targets.length === 0) {
      window.removeEventListener("keydown", handleTypeToFocusKeydown, true);
      listening = false;
    }
  };
}
