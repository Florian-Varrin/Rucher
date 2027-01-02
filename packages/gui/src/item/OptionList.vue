<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import type { OptionRow } from './rows.ts';

const props = defineProps<{ rows: readonly OptionRow[]; active: number; disabled: boolean }>();
const emit = defineEmits<{ pick: [index: number]; select: [index: number] }>();
const list = ref<HTMLOListElement | null>(null);
const current = () => list.value?.querySelector<HTMLElement>('[aria-current]');
const reveal = () => void nextTick(() => current()?.scrollIntoView({ block: 'nearest' }));

onMounted(reveal);
watch(() => props.active, reveal);
defineExpose({ focus: () => void nextTick(() => current()?.focus()), reveal });
</script>

<template>
  <ol ref="list" class="options" aria-label="Options" data-testid="item-options">
    <li v-for="(row, index) in rows" :key="row.id">
      <button
        type="button"
        :class="{ active: index === active }"
        :tabindex="index === active ? 0 : -1"
        :aria-current="index === active ? 'true' : undefined"
        :aria-pressed="row.picked ? 'true' : undefined"
        :aria-keyshortcuts="index < 9 ? String(index + 1) : undefined"
        :data-testid="`option-${row.id}`"
        :aria-disabled="disabled || row.option.unavailable ? 'true' : undefined"
        @focus="emit('select', index)"
        @click="emit('pick', index)"
      >
        <span class="number" aria-hidden="true">{{ index < 9 ? index + 1 : '' }}</span>
        <span class="label"
          >{{ row.label
          }}<span v-if="row.description" class="muted"> · {{ row.description }}</span></span
        >
        <span v-if="row.picked" class="muted">picked</span>
        <span v-if="row.recommended" class="muted">recommended</span>
      </button>
    </li>
  </ol>
</template>

<style scoped>
.options {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
button {
  display: flex;
  gap: 12px;
  align-items: baseline;
  width: 100%;
  padding: 5px 12px;
  border: 0;
  border-radius: 8px;
  background: none;
  text-align: left;
  color: var(--fg-2);
}
button.active {
  background: #33363e;
  color: var(--fg-strong);
}
button[aria-disabled='true'] {
  opacity: 0.5;
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
button.active:focus-visible {
  outline: none;
}
.number {
  flex: none;
  width: 12px;
  color: var(--muted);
}
.label {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.muted {
  color: var(--muted);
  font-size: var(--fs);
}
</style>
