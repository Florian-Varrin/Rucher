<script setup lang="ts">
import { computed, ref } from 'vue';

const props = defineProps<{
  options: readonly string[];
  modelValue: string | readonly string[] | undefined;
  multi?: boolean;
  // Multi only: numbers the selected pills in selection order.
  ordered?: boolean;
  // Multi and ordered: marks the first selected pill as the default.
  defaultFirst?: boolean;
  readonly?: boolean;
  // Single only: clicking the selected pill emits an empty string.
  clearable?: boolean;
  label: string;
  testid?: string;
  labels?: Readonly<Record<string, string>>;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | string[]] }>();

const selected = computed<readonly string[]>(() =>
  props.modelValue === undefined
    ? []
    : typeof props.modelValue === 'string'
      ? [props.modelValue]
      : props.modelValue,
);
const group = ref<HTMLElement>();

function text(option: string): string {
  const base = props.labels?.[option] ?? option;
  const index = selected.value.indexOf(option);
  if (!props.multi || index === -1) return base;
  const number = props.ordered ? `${index + 1} · ` : '';
  const mark = props.defaultFirst && index === 0 ? ' (default)' : '';
  return `${number}${base}${mark}`;
}

function toggle(option: string): void {
  if (props.readonly) return;
  if (!props.multi) {
    emit('update:modelValue', props.clearable && selected.value[0] === option ? '' : option);
    return;
  }
  const next = selected.value.filter((value) => value !== option);
  if (next.length === selected.value.length) next.push(option);
  emit('update:modelValue', next);
}

function tabbable(option: string): boolean {
  if (props.multi) return true;
  const checked = props.options.find((candidate) => selected.value.includes(candidate));
  return option === (checked ?? props.options[0]);
}

function move(event: KeyboardEvent, by: -1 | 1): void {
  const buttons = [...(group.value?.querySelectorAll<HTMLElement>('button') ?? [])];
  const index = buttons.indexOf(event.target as HTMLElement);
  const next = (index + by + buttons.length) % buttons.length;
  buttons[next]?.focus();
  if (!props.multi && !props.readonly) toggle(props.options[next]!);
  event.preventDefault();
}
</script>

<template>
  <div
    ref="group"
    class="pills"
    :role="multi ? 'group' : 'radiogroup'"
    :aria-label="label"
    :data-testid="testid"
  >
    <button
      v-for="option in options"
      :key="option"
      type="button"
      :role="multi ? undefined : 'radio'"
      :aria-pressed="multi ? selected.includes(option) : undefined"
      :aria-checked="multi ? undefined : selected.includes(option)"
      :tabindex="tabbable(option) ? 0 : -1"
      :aria-disabled="readonly || undefined"
      :class="{ on: selected.includes(option) }"
      :data-testid="testid ? `${testid}-${option}` : undefined"
      @click="toggle(option)"
      @keydown.right.exact="move($event, 1)"
      @keydown.down.exact="move($event, 1)"
      @keydown.left.exact="move($event, -1)"
      @keydown.up.exact="move($event, -1)"
    >
      {{ text(option) }}
    </button>
  </div>
</template>

<style scoped>
.pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
button {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-s, 11px);
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--border, #2c2e34);
  background: transparent;
  color: var(--muted-2, #85857f);
  cursor: pointer;
}
button:hover {
  border-color: var(--border-strong, #3a3c43);
  color: var(--fg-2, #c8c8c3);
}
button.on {
  background: var(--fg, #e6e6e3);
  border-color: var(--fg, #e6e6e3);
  color: var(--bg, #131417);
}
button[aria-disabled='true'] {
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--accent, #f59e0b);
  outline-offset: 1px;
}
</style>
