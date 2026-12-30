// A dialog's backdrop targets the dialog itself, as its own empty areas and borders do.
function outside(event: MouseEvent): boolean {
  const window = event.currentTarget as HTMLElement;
  if (event.target !== window) return false;
  if (window.tagName !== 'DIALOG') return true;
  const { left, right, top, bottom } = window.getBoundingClientRect();
  const { clientX: x, clientY: y } = event;
  return x < left || x >= right || y < top || y >= bottom;
}

// `press` and `release` on the mousedown and mouseup of a window, or of the page dimmed around it.
export function clickOutside(act: () => void) {
  let pressed = false;
  return {
    press(event: MouseEvent): void {
      const out = outside(event);
      pressed = out && event.button === 0;
      // The focus stays in the window.
      if (out) event.preventDefault();
    },
    release(event: MouseEvent): void {
      const was = pressed;
      pressed = false;
      // The second click of a double click would confirm what the first only warned about.
      if (was && event.button === 0 && event.detail <= 1 && outside(event)) act();
    },
  };
}
