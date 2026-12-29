<script setup lang="ts">
import { computed } from 'vue';
import { type Layout, lockSelection, PANELS, type Side, SPECS, STEP } from './layout.ts';

// `specs` lies above its panel and sets a height; a side lies beside its panel and sets a width.
const props = defineProps<{
  layout: Layout;
  side: Side | 'specs';
  label: string;
  // The panel's size on screen, which a low window keeps under the saved one.
  shown?: () => number;
}>();

const vertical = props.side === 'specs';
// Moving right widens the left panel and narrows the right one; moving up makes `specs` taller.
const direction = props.side === 'left' ? 1 : -1;
const bounds = props.side === 'specs' ? SPECS : PANELS[props.side];
const value = computed(() =>
  props.side === 'specs' ? props.layout.specs.height : props.layout.widths[props.side],
);
const current = (): number => props.shown?.() || value.value;

function resize(size: number): void {
  if (props.side === 'specs') props.layout.resizeSpecs(size);
  else props.layout.resize(props.side, size);
}

function reset(): void {
  if (props.side === 'specs') props.layout.resetSpecs();
  else props.layout.reset(props.side);
}

const pointer = (event: PointerEvent): number => (vertical ? event.clientY : event.clientX);

let origin: { at: number; size: number } | null = null;
let unlock: (() => void) | null = null;

function down(event: PointerEvent): void {
  if (event.button !== 0) return;
  event.preventDefault();
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  target.focus();
  unlock?.();
  unlock = lockSelection(document.body.style, vertical ? 'row-resize' : 'col-resize');
  origin = { at: pointer(event), size: current() };
}

function move(event: PointerEvent): void {
  if (!origin) return;
  resize(origin.size + direction * (pointer(event) - origin.at));
}

function up(): void {
  origin = null;
  unlock?.();
  unlock = null;
}

function key(event: KeyboardEvent): void {
  const size = current();
  const step = event.shiftKey ? STEP * 4 : STEP;
  const [shrink, grow] = vertical
    ? ['ArrowDown', 'ArrowUp']
    : direction > 0
      ? ['ArrowLeft', 'ArrowRight']
      : ['ArrowRight', 'ArrowLeft'];
  const moves: Record<string, number> = {
    [shrink!]: size - step,
    [grow!]: size + step,
    Home: bounds.min,
    End: bounds.max,
  };
  const next = moves[event.key];
  if (next === undefined) return;
  event.preventDefault();
  resize(next);
}
</script>

<template>
  <div
    class="splitter"
    :class="vertical ? 'horizontal' : side"
    role="separator"
    tabindex="0"
    :aria-orientation="vertical ? 'horizontal' : 'vertical'"
    :aria-label="label"
    :aria-valuenow="value"
    :aria-valuemin="bounds.min"
    :aria-valuemax="bounds.max"
    :data-testid="`splitter-${side}`"
    title="Drag or use the arrow keys; double-click resets"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @pointercancel="up"
    @lostpointercapture="up"
    @dblclick="reset"
    @keydown="key"
  />
</template>

<style scoped>
.splitter {
  flex: none;
  width: 1px;
  cursor: col-resize;
  background: var(--border);
  background-clip: content-box;
  padding: 0 2px;
  touch-action: none;
  position: relative;
  z-index: 1;
}
/* Takes no room: the line lies on the panel's edge and the grab area overlaps both sides. */
.splitter.left {
  margin: 0 -2px 0 -3px;
}
.splitter.right {
  margin: 0 -3px 0 -2px;
}
.splitter.horizontal {
  width: auto;
  height: 1px;
  padding: 2px 0;
  margin: -2px 0 -3px;
  cursor: row-resize;
}
.splitter:hover,
.splitter:focus-visible {
  background-color: var(--focus);
  outline: none;
}
</style>
