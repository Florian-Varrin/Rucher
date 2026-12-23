<script setup lang="ts">
import { type Layout, lockSelection, PANELS, type Side, STEP } from './layout.ts';

const props = defineProps<{ layout: Layout; side: Side; label: string }>();

// Moving right widens the left panel and narrows the right one.
const direction = props.side === 'left' ? 1 : -1;

let origin: { x: number; width: number } | null = null;
let unlock: (() => void) | null = null;

function down(event: PointerEvent): void {
  if (event.button !== 0) return;
  event.preventDefault();
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  target.focus();
  unlock?.();
  unlock = lockSelection(document.body.style);
  origin = { x: event.clientX, width: props.layout.widths[props.side] };
}

function move(event: PointerEvent): void {
  if (!origin) return;
  props.layout.resize(props.side, origin.width + direction * (event.clientX - origin.x));
}

function up(): void {
  origin = null;
  unlock?.();
  unlock = null;
}

function key(event: KeyboardEvent): void {
  const width = props.layout.widths[props.side];
  const step = event.shiftKey ? STEP * 4 : STEP;
  const moves: Record<string, number> = {
    ArrowLeft: width - direction * step,
    ArrowRight: width + direction * step,
    Home: PANELS[props.side].min,
    End: PANELS[props.side].max,
  };
  const next = moves[event.key];
  if (next === undefined) return;
  event.preventDefault();
  props.layout.resize(props.side, next);
}
</script>

<template>
  <div
    class="splitter"
    :class="side"
    role="separator"
    tabindex="0"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-valuenow="layout.widths[side]"
    :aria-valuemin="PANELS[side].min"
    :aria-valuemax="PANELS[side].max"
    :data-testid="`splitter-${side}`"
    title="Drag or use the arrow keys; double-click resets"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @pointercancel="up"
    @lostpointercapture="up"
    @dblclick="layout.reset(side)"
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
.splitter:hover,
.splitter:focus-visible {
  background-color: var(--focus);
  outline: none;
}
</style>
