export function focusAdjacentMenuItem(event: KeyboardEvent, direction: "previousElementSibling" | "nextElementSibling") {
  const adjacent = event.currentTarget instanceof HTMLElement && event.currentTarget[direction];
  if (adjacent instanceof HTMLElement) adjacent.focus();
}
