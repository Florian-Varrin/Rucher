<script setup lang="ts">
import { ref } from 'vue';

const props = defineProps<{
  options: readonly string[];
  modelValue: string;
  label: string;
  testid?: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const group = ref<HTMLElement>();

function tabbable(option: string): boolean {
  const checked = props.options.includes(props.modelValue) ? props.modelValue : props.options[0];
  return option === checked;
}

function move(event: KeyboardEvent, by: -1 | 1): void {
  const buttons = [...(group.value?.querySelectorAll<HTMLElement>('button') ?? [])];
  const index = buttons.indexOf(event.target as HTMLElement);
  const next = (index + by + buttons.length) % buttons.length;
  buttons[next]?.focus();
  emit('update:modelValue', props.options[next]!);
  event.preventDefault();
}
</script>

<template>
  <div ref="group" class="pills" role="radiogroup" :aria-label="label" :data-testid="testid">
    <button
      v-for="option in options"
      :key="option"
      type="button"
      role="radio"
      :aria-checked="modelValue === option"
      :tabindex="tabbable(option) ? 0 : -1"
      :class="{ on: modelValue === option }"
      :data-testid="testid ? `${testid}-${option}` : undefined"
      @click="emit('update:modelValue', option)"
      @keydown.right.exact="move($event, 1)"
      @keydown.down.exact="move($event, 1)"
      @keydown.left.exact="move($event, -1)"
      @keydown.up.exact="move($event, -1)"
    >
      {{ option }}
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
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
