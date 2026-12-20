<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

export interface PaletteAction {
  id: string;
  label: string;
  run: () => void;
}

const props = defineProps<{ open: boolean; actions: PaletteAction[] }>();
const emit = defineEmits<{ close: [] }>();
const query = ref('');
const field = ref<HTMLInputElement | null>(null);
const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return needle
    ? props.actions.filter((action) => action.label.toLowerCase().includes(needle))
    : props.actions;
});

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    query.value = '';
    await nextTick();
    field.value?.focus();
  },
);

function pick(action: PaletteAction): void {
  emit('close');
  action.run();
}

function key(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('close');
  } else if (event.key === 'Enter' && filtered.value[0]) {
    event.preventDefault();
    pick(filtered.value[0]);
  }
}
</script>

<template>
  <div v-if="open" class="backdrop" data-testid="palette" @click.self="emit('close')">
    <div class="palette" role="dialog" aria-label="Palette" @keydown="key">
      <input
        ref="field"
        v-model="query"
        data-testid="palette-query"
        aria-label="Filter actions"
        placeholder="Find an action…"
      />
      <ul>
        <li v-for="action in filtered" :key="action.id">
          <button type="button" :data-testid="`palette-${action.id}`" @click="pick(action)">
            {{ action.label }}
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  background: rgb(0 0 0 / 0.55);
  display: flex;
  justify-content: center;
  padding-top: 12vh;
  z-index: 20;
}
.palette {
  width: min(32rem, 92vw);
  background: var(--panel-2);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  padding: 8px;
  height: fit-content;
  box-shadow: 0 16px 48px rgb(0 0 0 / 0.5);
  font-size: var(--fs-l);
}
input {
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  color: inherit;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 7px 10px;
}
ul {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
}
button {
  all: unset;
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 6px 10px;
  border-radius: 4px;
  color: var(--fg-2);
  font-size: var(--fs);
  cursor: pointer;
}
button:hover,
button:focus-visible {
  background: var(--selected);
  color: var(--fg);
}
</style>
