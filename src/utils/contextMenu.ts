/** Open the same menu from the keyboard without coupling callers to pointer coordinates. */
export function keyboardContextMenu(event: KeyboardEvent, open: (event: MouseEvent) => void) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  if (!(event.currentTarget instanceof HTMLElement)) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  open(new MouseEvent('contextmenu', { clientX: rect.left + 12, clientY: rect.bottom }));
}
