<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { PupitreState } from '../pupitre/store.ts';
import type { Category } from './draft.ts';
import Definition from './Definition.vue';
import type { Editors, Row } from './store.ts';

const props = defineProps<{ editors: Editors; pupitre: PupitreState }>();
const state = props.editors.state;
const workspaces = computed(() =>
  (props.pupitre.snapshot?.workspaces ?? []).flatMap((view) => view.workspace ?? []),
);
const dialog = ref<HTMLElement>();

const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'kinds', label: 'Kinds' },
  { id: 'workflows', label: 'Workflows' },
];

// Esc closes from anywhere, focus lost to the page included; focus goes back where it was.
const opener = document.activeElement as HTMLElement | null;
function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  props.editors.hide();
}
onMounted(() => {
  window.addEventListener('keydown', onKey, true);
  void nextTick(() => dialog.value?.focus());
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey, true);
  opener?.focus();
});

function summary(row: Row): string {
  if (!row.valid) return 'invalid';
  if ('abbr' in row) return [row.abbr, row.mode, row.access?.join('+')].filter(Boolean).join(' · ');
  return row.steps?.join(' → ') ?? '';
}

function workspaceChanged(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  void props.editors.setWorkspace(value || null);
}
</script>

<template>
  <div class="backdrop" @click.self="editors.hide()">
    <div
      ref="dialog"
      class="editors"
      role="dialog"
      aria-modal="true"
      aria-labelledby="editors-title"
      tabindex="-1"
      data-testid="editors"
    >
      <header>
        <h2 id="editors-title">Kinds and workflows</h2>
        <div role="tablist" aria-label="Definitions" class="tabs">
          <button
            v-for="category in CATEGORIES"
            :key="category.id"
            type="button"
            role="tab"
            :aria-selected="state.category === category.id"
            :data-testid="`editors-tab-${category.id}`"
            @click="editors.setCategory(category.id)"
          >
            {{ category.label }}
          </button>
        </div>
        <label class="workspace">
          Workspace
          <select
            :value="state.workspace ?? ''"
            data-testid="editors-workspace"
            @change="workspaceChanged"
          >
            <option value="">(none: built-in and user)</option>
            <option v-for="workspace in workspaces" :key="workspace" :value="workspace">
              {{ workspace }}
            </option>
          </select>
        </label>
        <span v-if="state.busy" class="muted" role="status">…</span>
        <button
          type="button"
          class="close"
          aria-label="Close the editors"
          data-testid="editors-close"
          @click="editors.hide()"
        >
          ✕
        </button>
      </header>
      <p v-if="state.error" class="error" role="alert" data-testid="editors-error">
        {{ state.error }}
      </p>
      <div class="body">
        <nav class="list" :aria-label="state.category">
          <ul>
            <li v-for="row in state.rows" :key="row.name">
              <button
                type="button"
                class="row"
                :aria-current="state.selected === row.name"
                :data-testid="`definition-${row.name}`"
                @click="editors.select(row.name)"
              >
                <span class="name">{{ row.name }}</span>
                <span class="layer" :data-layer="row.layer">{{ row.layer }}</span>
                <span class="summary" :class="{ invalid: !row.valid }">{{ summary(row) }}</span>
                <span v-if="row.extends" class="summary">extends {{ row.extends }}</span>
              </button>
            </li>
          </ul>
          <button
            type="button"
            class="new"
            data-testid="definition-new"
            @click="editors.create(state.workspace ? 'workspace' : 'user')"
          >
            New {{ state.category === 'kinds' ? 'kind' : 'workflow' }}
          </button>
        </nav>
        <Definition :editors="editors" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  background: rgb(0 0 0 / 35%);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
}
.editors {
  display: flex;
  flex-direction: column;
  width: min(72rem, 96vw);
  height: min(48rem, 92vh);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 8px 32px rgb(0 0 0 / 25%);
}
.editors:focus {
  outline: none;
}
header {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-size: 1rem;
}
.tabs {
  display: flex;
  gap: 0.2rem;
}
.tabs button {
  border: 1px solid var(--border);
  background: none;
  color: inherit;
  border-radius: 4px;
  padding: 0.15rem 0.6rem;
  cursor: pointer;
}
.tabs button[aria-selected='true'] {
  background: var(--selected);
  border-color: var(--accent);
}
.workspace {
  font-size: 0.85rem;
  display: flex;
  gap: 0.4rem;
  align-items: center;
}
.close {
  margin-left: auto;
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
  font-size: 1rem;
}
.error {
  margin: 0;
  padding: 0.3rem 1rem;
  color: var(--danger);
  overflow-wrap: anywhere;
}
.body {
  flex: 1;
  display: grid;
  grid-template-columns: 18rem 1fr;
  min-height: 0;
}
.list {
  border-right: 1px solid var(--border);
  overflow-y: auto;
  padding: 0.4rem;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.row {
  all: unset;
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.1rem 0.5rem;
  width: 100%;
  padding: 0.3rem 0.5rem;
  border-radius: 4px;
  cursor: pointer;
}
.row:hover {
  background: var(--hover);
}
.row[aria-current='true'] {
  background: var(--selected);
}
.row:focus-visible {
  outline: 2px solid var(--accent);
}
.name {
  font-weight: 600;
}
.layer {
  font-size: 0.72rem;
  color: var(--muted);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0 0.3rem;
}
.layer[data-layer='user'] {
  border-color: var(--accent);
  color: var(--accent);
}
.layer[data-layer='workspace'] {
  border-color: var(--warning);
  color: var(--warning);
}
.summary {
  width: 100%;
  font-size: 0.78rem;
  color: var(--muted);
}
.invalid {
  color: var(--danger);
}
.new {
  margin: 0.6rem 0.5rem;
}
.muted {
  color: var(--muted);
}
</style>
