<script setup lang="ts">
import { type Layout, lockSelection, type Side, STEP } from './layout.ts';

const props = defineProps<{ layout: Layout; side: Side; label: string; testid?: string }>();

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
    Home: props.layout.panels[props.side].min,
    End: props.layout.panels[props.side].max,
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
    role="separator"
    tabindex="0"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-valuenow="layout.widths[side]"
    :aria-valuemin="layout.panels[side].min"
    :aria-valuemax="layout.panels[side].max"
    :data-testid="testid ?? `splitter-${side}`"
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
  width: 5px;
  cursor: col-resize;
  background: var(--border);
  background-clip: content-box;
  padding: 0 2px;
  touch-action: none;
}
.splitter:hover,
.splitter:focus-visible {
  background-color: var(--accent);
  outline: none;
}
</style>
