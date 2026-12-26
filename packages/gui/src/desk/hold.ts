import { ref } from 'vue';

// Farther than the two clicks of a double click stand apart.
const MOVED_PX = 8;

// After a click the page stays put under the pointer, and no other button there takes a second one,
// until the pointer moves, scrolls or a key is pressed.
export function createHold() {
  const held = ref(false);
  let at: { x: number; y: number; button: EventTarget | null } | null = null;

  const near = ({ clientX, clientY }: MouseEvent) =>
    at !== null && Math.hypot(clientX - at.x, clientY - at.y) <= MOVED_PX;
  const moved = (event: Event) => {
    if (!near(event as MouseEvent)) release();
  };

  function release(): void {
    at = null;
    held.value = false;
    window.removeEventListener('pointermove', moved, true);
    window.removeEventListener('wheel', release, true);
    window.removeEventListener('keydown', release, true);
  }

  // False for a click to ignore.
  function accept(event: MouseEvent): boolean {
    // A button pressed from the keyboard.
    if (event.detail === 0) {
      release();
      return true;
    }
    if (near(event) && event.currentTarget !== at!.button) return false;
    at = { x: event.clientX, y: event.clientY, button: event.currentTarget };
    held.value = true;
    window.addEventListener('pointermove', moved, true);
    window.addEventListener('wheel', release, true);
    window.addEventListener('keydown', release, true);
    return true;
  }

  return { held, accept, release };
}

export type Hold = ReturnType<typeof createHold>;
