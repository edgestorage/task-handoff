export function openContextMenuOnClick(event: MouseEvent) {
  if (event.button !== 0 || event.ctrlKey) return;
  const trigger = event.currentTarget;
  if (!(trigger instanceof HTMLElement)) return;
  const rect = trigger.getBoundingClientRect();
  const fromKeyboard = event.detail === 0;
  trigger.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: fromKeyboard ? rect.left + rect.width / 2 : event.clientX,
    clientY: fromKeyboard ? rect.bottom : event.clientY,
  }));
}
