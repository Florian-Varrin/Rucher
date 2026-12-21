<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { DeskState } from '../desk/store.ts';
import Pills from '../ui/Pills.vue';
import type { Category } from './draft.ts';
import Definition from './Definition.vue';
import type { Editors, Row } from './store.ts';

const props = defineProps<{ editors: Editors; desk: DeskState; page?: boolean }>();
const state = props.editors.state;
const workspaces = computed(() =>
  (props.desk.snapshot?.workspaces ?? []).flatMap((view) => view.workspace ?? []),
);
const dialog = ref<HTMLElement>();

const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'kinds', label: 'Types' },
  { id: 'workflows', label: 'Workflows' },
];

const GLOBAL = '*';
const scopes = computed(() => [GLOBAL, ...workspaces.value]);
const GROUPS = [
  { layer: 'built-in', title: 'Built-in', hint: 'shipped with Rucher' },
  { layer: 'user', title: 'User', hint: '' },
  { layer: 'workspace', title: 'Workspace', hint: '' },
] as const;
const groups = computed(() =>
  GROUPS.map((group) => {
    const rows = state.rows.filter((row) => row.layer === group.layer);
    const path = rows.find((row) => row.path)?.path;
    return { ...group, rows, hint: group.hint || (path ? path.replace(/\/[^/]*$/, '/') : '') };
  }).filter((group) => group.rows.length > 0 || group.layer === 'user'),
);

// Esc closes the modal from anywhere, focus lost to the page included, unless a field took it; focus goes back where it was.
const opener = document.activeElement as HTMLElement | null;
function onKey(event: KeyboardEvent): void {
  if (props.page || event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  props.editors.hide();
}
onMounted(() => {
  if (props.page) return;
  window.addEventListener('keydown', onKey);
  void nextTick(() => dialog.value?.focus());
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  if (!props.page) opener?.focus();
});

function summary(row: Row): string {
  if (!row.valid) return 'invalid';
  if ('steps' in row) return `${row.steps?.length ?? 0} steps`;
  return '';
}

function scopeChanged(value: string | string[]): void {
  void props.editors.setWorkspace(value === GLOBAL ? null : (value as string));
}
</script>

<template>
  <div :class="page ? 'page' : 'backdrop'" @click.self="!page && editors.hide()">
    <div
      ref="dialog"
      class="editors"
      :class="{ modal: !page }"
      :role="page ? undefined : 'dialog'"
      :aria-modal="page ? undefined : 'true'"
      :aria-label="page ? 'Types and workflows' : undefined"
      aria-labelledby="editors-title"
      tabindex="-1"
      data-testid="editors"
    >
      <header>
        <h2 id="editors-title" class="sr-only">Types and workflows</h2>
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
        <span class="muted">scope</span>
        <Pills
          :model-value="state.workspace ?? GLOBAL"
          label="Scope"
          testid="editors-workspace"
          :options="scopes"
          :labels="{ [GLOBAL]: 'Global' }"
          @update:model-value="scopeChanged"
        />
        <span v-if="state.busy" class="muted" role="status">…</span>
        <span class="muted hint">The .md files stay the source of truth, reloaded live</span>
        <button
          v-if="!page"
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
          <section v-for="group in groups" :key="group.layer" class="group">
            <h3>{{ group.title }}</h3>
            <p v-if="group.hint" class="path">{{ group.hint }}</p>
            <ul>
              <li v-for="row in group.rows" :key="row.name">
                <button
                  type="button"
                  class="row"
                  :aria-current="state.selected === row.name"
                  :data-testid="`definition-${row.name}`"
                  @click="editors.select(row.name)"
                >
                  <span v-if="'abbr' in row && row.abbr" class="abbr">[{{ row.abbr }}]</span>
                  <span class="name">{{ row.name }}</span>
                  <span class="summary" :class="{ invalid: !row.valid }">{{ summary(row) }}</span>
                </button>
              </li>
            </ul>
          </section>
          <button
            type="button"
            class="new"
            data-testid="definition-new"
            @click="editors.create(state.workspace ? 'workspace' : 'user')"
          >
            + new {{ state.category === 'kinds' ? 'type' : 'workflow' }}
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
  background: rgb(0 0 0 / 55%);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
}
.page {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.editors {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--bg, #131417);
  color: var(--fg, #e6e6e3);
}
.editors.modal {
  flex: none;
  width: min(72rem, 96vw);
  height: min(48rem, 92vh);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 8px;
  box-shadow: 0 8px 32px rgb(0 0 0 / 50%);
}
.editors:focus {
  outline: none;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border, #2c2e34);
}
.tabs {
  display: flex;
  gap: 6px;
  margin-right: 8px;
}
.tabs button {
  border: 1px solid var(--border, #2c2e34);
  background: transparent;
  color: var(--fg-2, #c8c8c3);
  border-radius: 8px;
  padding: 5px 12px;
  font-size: var(--fs-l, 13px);
  cursor: pointer;
}
.tabs button[aria-selected='true'] {
  background: var(--fg, #e6e6e3);
  border-color: var(--fg, #e6e6e3);
  color: var(--bg, #131417);
}
.hint {
  margin-left: auto;
}
.close {
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
  font-size: 1rem;
}
.error {
  margin: 0;
  padding: 6px 16px;
  color: var(--danger, #f87171);
  overflow-wrap: anywhere;
}
.body {
  flex: 1;
  display: grid;
  grid-template-columns: 15rem 1fr;
  min-height: 0;
}
.list {
  border-right: 1px solid var(--border, #2c2e34);
  overflow-y: auto;
  padding: 14px 8px;
}
.group {
  margin-bottom: 14px;
}
h3 {
  margin: 0 8px;
  font-size: var(--fs-s, 11px);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted, #9c9c96);
}
.path {
  margin: 0 8px 4px;
  font-size: var(--fs-xs, 10px);
  color: var(--muted-2, #85857f);
  font-family: var(--mono, ui-monospace, monospace);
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
  align-items: baseline;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 6px;
  cursor: pointer;
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-l, 13px);
}
.row:hover {
  background: var(--panel-2, #1c1d21);
}
.row[aria-current='true'] {
  background: var(--panel-2, #1c1d21);
  box-shadow: inset 0 0 0 1px var(--border, #2c2e34);
}
.row:focus-visible {
  outline: 2px solid var(--accent, #f59e0b);
}
.abbr {
  color: var(--muted, #9c9c96);
  font-size: var(--fs-s, 11px);
}
.summary {
  margin-left: auto;
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
}
.invalid {
  color: var(--danger, #f87171);
}
.new {
  margin: 4px 8px;
  border: 1px solid var(--border-strong, #3a3c43);
  background: transparent;
  color: var(--fg, #e6e6e3);
  border-radius: 8px;
  padding: 5px 12px;
  font-size: var(--fs, 12px);
  cursor: pointer;
}
.muted {
  color: var(--muted, #9c9c96);
  font-size: var(--fs-s, 11px);
}
</style>
