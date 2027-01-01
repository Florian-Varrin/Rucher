import { computed, ref, watch } from 'vue';
import type { SettingRow } from '@rucher/protocol';
import type { Settings } from './store.ts';

const UP = new Set(['End', 'ArrowRight', 'ArrowUp', 'PageUp']);
const DOWN = new Set(['Home', 'ArrowLeft', 'ArrowDown', 'PageDown']);

/** The maximum room of the machine, as its buttons and its slider show and write it. */
export function useRoom(props: { row: SettingRow; settings: Settings }) {
  const dragged = ref<number | null>(null);
  let wanted: number | null = null;
  let saving = false;

  const shown = computed(() => {
    const room = props.row.room;
    if (!room) return null;
    const moved = room.choices.find(
      (choice) => choice.percent === dragged.value && choice.percent !== room.position,
    );
    return {
      ...(moved ? { ...moved, note: null } : room.current),
      position: dragged.value ?? room.position,
    };
  });

  // Set elsewhere meanwhile: an undo, the file, the other button.
  watch(
    () => props.row.value,
    () => {
      if (!saving) dragged.value = null;
    },
  );

  // Brought back to its start, a slider sends no change event to end on.
  function drag(percent: number): void {
    dragged.value = percent === props.row.room?.position ? null : percent;
  }

  // A value off the slider leaves the thumb at an end, where such a key moves nothing.
  function push(key: string): void {
    const room = props.row.room;
    if (!room || room.current.percent === room.position) return;
    const ends = room.choices.map((choice) => choice.percent);
    const end = UP.has(key) ? Math.max(...ends) : DOWN.has(key) ? Math.min(...ends) : null;
    if (end === room.position && dragged.value === null) void release(end);
  }

  // One write at a time, so that an arrow held down ends on the last position.
  async function release(percent: number): Promise<void> {
    dragged.value = percent;
    wanted = percent;
    if (saving) return;
    saving = true;
    while (wanted !== null) {
      const next = `${wanted}%`;
      wanted = null;
      if (next === props.row.value) continue;
      if (!(await props.settings.change(props.row.key, next))) wanted = null;
    }
    saving = false;
    dragged.value = null;
  }

  function automatic(): void {
    if (!props.row.room?.custom) return;
    wanted = null;
    void props.settings.reset(props.row.key);
  }

  function custom(): void {
    if (props.row.room?.custom) return;
    void props.settings.change(props.row.key, '100%');
  }

  return { shown, drag, push, release, automatic, custom };
}
