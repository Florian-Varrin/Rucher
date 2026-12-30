import { onUnmounted, ref } from 'vue';

// Overlay scrollbars lie on the content and are no part of the box's own size.
const SCROLLBAR = 14;

function onScrollbar(box: HTMLElement, event: MouseEvent): boolean {
  const { left, top } = box.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = box;
  const x = event.clientX - left - box.clientLeft;
  const y = event.clientY - top - box.clientTop;
  const upright = box.scrollHeight > height && box.offsetWidth - width < SCROLLBAR / 2;
  const flat = box.scrollWidth > width && box.offsetHeight - height < SCROLLBAR / 2;
  return x >= width - (upright ? SCROLLBAR : 0) || y >= height - (flat ? SCROLLBAR : 0);
}

// Scrolls a box by dragging its empty areas. `hover` and `press` go on the box.
export function dragToPan() {
  const movable = ref(false);
  const panning = ref(false);
  let from = { x: 0, y: 0, left: 0, top: 0 };
  let box: HTMLElement | null = null;

  function hover(event: MouseEvent): void {
    const over = event.currentTarget as HTMLElement;
    movable.value = over.scrollWidth > over.clientWidth || over.scrollHeight > over.clientHeight;
  }

  function move(event: MouseEvent): void {
    if (!box) return;
    // Released outside the app's window.
    if ((event.buttons & 1) === 0) return end();
    box.scrollLeft = from.left + from.x - event.clientX;
    box.scrollTop = from.top + from.y - event.clientY;
  }

  function end(): void {
    box = null;
    panning.value = false;
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', end);
    window.removeEventListener('blur', end);
  }

  function press(event: MouseEvent): void {
    const over = event.currentTarget as HTMLElement;
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    if (onScrollbar(over, event)) return;
    // Keeps the focus where it is, and selects no text.
    event.preventDefault();
    hover(event);
    if (!movable.value) return;
    box = over;
    from = { x: event.clientX, y: event.clientY, left: over.scrollLeft, top: over.scrollTop };
    panning.value = true;
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', end);
    window.addEventListener('blur', end);
  }

  onUnmounted(end);
  return { movable, panning, hover, press };
}
