<script setup lang="ts">
import { ref } from 'vue';
import { direction, stepOf } from '../shell/commands.ts';
import type { RunField, RunRow } from './plan.ts';

const props = defineProps<{
  title: string;
  fields: readonly RunRow[];
  // The plan is being written: nothing is picked until it is read back.
  busy?: boolean | undefined;
}>();
const emit = defineEmits<{ set: [field: RunField, value: string | null]; leave: [] }>();

const root = ref<HTMLElement | null>(null);

type Field = RunRow;

// A value the step writes that is not offered still shows as the one in place.
const choicesOf = ({ value, choices }: Field): Field['choices'] =>
  value === null || choices.some((choice) => choice.value === value)
    ? choices
    : [...choices, { value, label: value }];

const explanationOf = (field: Field) =>
  field.choices.find((choice) => choice.value === field.value)?.explanation;

const refusedOf = (field: Field) => field.choices.filter((choice) => choice.unavailable);

function pick(field: Field, choice: Field['choices'][number]): void {
  if (props.busy || choice.unavailable || choice.value === field.value) return;
  emit('set', field.field, choice.value);
}

const rows = (): HTMLButtonElement[][] =>
  [...(root.value?.querySelectorAll('[role="group"]') ?? [])].map((row) => [
    ...row.querySelectorAll('button'),
  ]);

const pressed = (row: HTMLButtonElement[]): HTMLButtonElement | undefined =>
  row.find((button) => button.getAttribute('aria-pressed') === 'true') ?? row[0];

function keydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    if (!event.repeat) emit('leave');
    return;
  }
  const way = direction(event);
  if (!way) return;
  event.preventDefault();
  const all = rows();
  const row = all.findIndex((buttons) => buttons.includes(event.target as HTMLButtonElement));
  if (row < 0) return;
  if (way === 'left' || way === 'right') {
    const buttons = all[row]!;
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    buttons[(at + stepOf(way) + buttons.length) % buttons.length]!.focus();
  } else pressed(all[row + stepOf(way)] ?? all[row]!)?.focus();
}

defineExpose({
  focus(): void {
    pressed(rows()[0] ?? [])?.focus();
  },
});
</script>

<template>
  <div ref="root" class="fields" data-testid="step-run" @keydown="keydown">
    <div
      v-for="field in fields"
      :key="field.field"
      class="row"
      role="group"
      :aria-label="`${field.label} of ${title}`"
      :aria-busy="busy"
      :data-testid="`step-${field.field}`"
    >
      <span class="name" aria-hidden="true">{{ field.label }}</span>
      <button
        v-for="choice in choicesOf(field)"
        :key="choice.value ?? ''"
        type="button"
        :class="{ on: choice.value === field.value, refused: choice.unavailable }"
        :aria-pressed="choice.value === field.value"
        :aria-disabled="busy || choice.unavailable !== undefined"
        :title="choice.unavailable ?? choice.explanation"
        @click="pick(field, choice)"
      >
        {{ choice.label }}
      </button>
      <span v-for="choice in refusedOf(field)" :key="choice.value!" class="why">
        no {{ choice.label }}: {{ choice.unavailable }}
      </span>
      <span v-if="explanationOf(field)" class="why explanation">{{ explanationOf(field) }}</span>
    </div>
  </div>
</template>

<style scoped>
.fields {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.name {
  width: 64px;
  color: var(--muted);
  font-size: var(--fs);
}
button {
  padding: 3px 9px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: transparent;
  color: var(--fg-2);
  font-size: var(--fs-s);
  /* Its focus outline scrolls into view with it. */
  scroll-margin: 4px;
}
button:hover {
  color: var(--fg-strong);
}
button.on {
  background: var(--fg-strong);
  border-color: var(--fg-strong);
  color: var(--bg);
  font-weight: 600;
}
button[aria-disabled='true'] {
  opacity: 0.5;
  cursor: progress;
}
button.refused {
  opacity: 0.5;
  cursor: not-allowed;
}
.why {
  color: var(--muted);
  font-size: var(--fs-s);
}
.explanation {
  flex-basis: 100%;
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
</style>
