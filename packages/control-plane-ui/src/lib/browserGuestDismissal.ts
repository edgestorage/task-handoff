const browserGuestPointerEvents = new WeakSet<Event>();

type RekaOutsideHandlerKey = "onInteractOutside" | "onPointerDownOutside";
type RekaOutsideHandler = ((event: Event) => void) | undefined;

type RekaForwardedContentProps = {
  onInteractOutside?: RekaOutsideHandler;
  onPointerDownOutside?: RekaOutsideHandler;
  onCloseAutoFocus?: RekaOutsideHandler;
};

export type RekaBrowserGuestDismissalGuard = ReturnType<typeof createRekaBrowserGuestDismissalGuard>;

function createPointerDownEvent(targetDocument: Document): Event {
  const view = targetDocument.defaultView;
  const init: PointerEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    buttons: 1,
    pointerType: "mouse",
    isPrimary: true,
  };
  if (typeof view?.PointerEvent === "function") return new view.PointerEvent("pointerdown", init);
  return new view.MouseEvent("pointerdown", init);
}

export function isBrowserGuestDismissalEvent(event: Event | null | undefined): boolean {
  if (!event) return false;
  if (browserGuestPointerEvents.has(event)) return true;
  const originalEvent = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent;
  return Boolean(originalEvent && browserGuestPointerEvents.has(originalEvent));
}

export function dismissHostFloatingLayersForBrowserGuest(targetDocument?: Document): boolean {
  const documentRef = targetDocument ?? (typeof document === "undefined" ? undefined : document);
  const body = documentRef?.body;
  if (!documentRef || !body) return false;
  const event = createPointerDownEvent(documentRef);
  browserGuestPointerEvents.add(event);
  return body.dispatchEvent(event);
}

export function createRekaBrowserGuestDismissalGuard() {
  let suppressCloseAutoFocus = false;
  return {
    handleOutsideInteraction(event: Event) {
      if (!event.defaultPrevented && isBrowserGuestDismissalEvent(event)) {
        suppressCloseAutoFocus = true;
      }
    },
    shouldSuppressCloseAutoFocus() {
      if (!suppressCloseAutoFocus) return false;
      suppressCloseAutoFocus = false;
      return true;
    },
  };
}

export function withRekaBrowserGuestDismissal<T extends object>(
  forwarded: T,
  guard: RekaBrowserGuestDismissalGuard,
  outsideHandlerKey: RekaOutsideHandlerKey,
): T {
  const source = forwarded as T & RekaForwardedContentProps;
  const forwardOutside = source[outsideHandlerKey];
  const forwardCloseAutoFocus = source.onCloseAutoFocus;
  return {
    ...source,
    [outsideHandlerKey]: (event: Event) => {
      forwardOutside?.(event);
      guard.handleOutsideInteraction(event);
    },
    onCloseAutoFocus: (event: Event) => {
      if (guard.shouldSuppressCloseAutoFocus()) {
        event.preventDefault();
        return;
      }
      forwardCloseAutoFocus?.(event);
    },
  } as T;
}
