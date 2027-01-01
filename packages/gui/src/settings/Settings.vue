<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { SettingCategory, SettingRow as Row } from '@rucher/protocol';
import { clickOutside } from '../ui/outside.ts';
import DefinitionEditor from './DefinitionEditor.vue';
import EditorFrame from './EditorFrame.vue';
import InstructionsPane from './InstructionsPane.vue';
import { isField, isTextField, settingsKey, stepCategory } from './keys.ts';
import { visibleRows } from './search.ts';
import SettingRow from './SettingRow.vue';
import type { FrameItem, Settings } from './store.ts';

const props = defineProps<{
  settings: Settings;
  pages: readonly string[];
}>();
const emit = defineEmits<{ returned: [] }>();

const dialog = ref<HTMLDialogElement | null>(null);
const search = ref<HTMLInputElement | null>(null);
const cats = ref<HTMLElement | null>(null);
const main = ref<HTMLElement | null>(null);
const outside = clickOutside(() => escape());
let opener: HTMLElement | null = null;
let placed = false;
let held: string | null = null;

const state = props.settings.state;
const categories = computed(() => props.settings.categories());
const rows = computed(() => visibleRows(props.settings.rows(), state.category, state.query));
const groups = computed(() => {
  const grouped: { title: string | null; rows: Row[] }[] = [];
  for (const row of rows.value) {
    const title = state.query.trim()
      ? (categories.value.find((item) => item.id === row.category)?.label ?? row.category)
      : row.group;
    const last = grouped.at(-1);
    if (last && last.title === title) last.rows.push(row);
    else grouped.push({ title, rows: [row] });
  }
  return grouped;
});
const category = computed(() => categories.value.find((item) => item.id === state.category));
const broken = computed(() => props.settings.broken());
const frameItems = computed((): FrameItem[] => {
  if (state.category === 'agents') {
    return [
      { id: 'default', label: 'Default', layer: 'Every type', group: 'All agents' },
      ...state.kinds,
    ];
  }
  if (state.category === 'presets') return state.presets;
  if (state.category === 'instructions') return state.instructions;
  return [];
});
function itemOf(row: Row): string | null {
  if (row.item) return row.item;
  if (row.item === null) return null;
  if (row.key === 'run.default' || row.key === 'run.effort' || row.key === 'run.allowed') {
    return 'default';
  }
  const deliver = /^deliver\.kinds\.([^.]+)\./.exec(row.key);
  if (deliver) return deliver[1]!;
  const kinds = /^run\.kinds\.([^.]+)$/.exec(row.key);
  if (kinds) return kinds[1]!;
  const run = /^run\.([^.]+)$/.exec(row.key);
  if (run && run[1] !== 'default' && run[1] !== 'effort' && run[1] !== 'allowed') return run[1]!;
  return null;
}

const frameRows = computed(() => {
  if (state.category !== 'agents') return [];
  const all = props.settings.rows().filter((row) => row.category === 'agents');
  const item = !state.selected || state.selected === 'default' ? 'default' : state.selected;
  return all.filter((row) => itemOf(row) === item);
});
const addLabel = computed(() => {
  if (props.settings.locked()) return '';
  if (state.category === 'agents') return 'New type';
  if (state.category === 'presets') return 'New preset';
  return '';
});
const showRows = computed(() => !props.settings.frame() || Boolean(state.query.trim()));
const pageName = computed(() => state.page ?? 'Global');

function enter(): void {
  const element = dialog.value;
  if (!element) return;
  if (!element.open) element.showModal();
  placeFocus();
}

function placeFocus(): void {
  if (placed) return;
  const active = document.activeElement as HTMLElement | null;
  if (
    active &&
    (cats.value?.contains(active) || main.value?.contains(active) || active === search.value)
  ) {
    placed = true;
    return;
  }
  const category = cats.value?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!category) return;
  category.focus();
  placed = true;
}

watch(
  () => state.open,
  async (open) => {
    if (open) {
      opener = document.activeElement as HTMLElement | null;
      placed = false;
      await nextTick();
      enter();
      return;
    }
    dialog.value?.close();
    await nextTick();
    if (opener?.isConnected && opener !== document.body) opener.focus();
    else emit('returned');
    opener = null;
  },
);

watch(
  () => [state.open, state.loading, categories.value.length] as const,
  async () => {
    if (!state.open) return;
    await nextTick();
    placeFocus();
  },
);

watch(
  () => [state.open, state.list, state.undo, state.loading] as const,
  () => {
    if (state.open) void recover();
  },
);

function close(): void {
  void props.settings.hide();
}

// A field saves when the press takes its focus, which can replace the Undo before the click.
let pressed: string | null = null;

function pressUndo(): void {
  pressed = props.settings.state.undo;
}

function clickUndo(event: MouseEvent): void {
  // A repeat click would take back what the first one just kept.
  if (event.detail > 1) return;
  void props.settings.undo(pressed);
  pressed = null;
}

function escape(): void {
  if (state.query) props.settings.setQuery('');
  else close();
}

function focusSearch(): void {
  search.value?.focus();
  search.value?.select();
}

function focusCategory(): void {
  cats.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
}

function enterSettings(): void {
  const root = main.value;
  const item = root?.querySelector<HTMLElement>('[data-item][aria-selected="true"]');
  const first =
    item ??
    root?.querySelector<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
    );
  first?.focus();
}

const CONTROLS =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

function focusLost(): boolean {
  const active = document.activeElement as HTMLElement | null;
  return (
    !active || active === document.body || !active.isConnected || !dialog.value?.contains(active)
  );
}

function restoreFocus(row: string | null): void {
  const host = row ? main.value?.querySelector(`[data-setting="${CSS.escape(row)}"]`) : null;
  const inControl = CONTROLS.split(', ')
    .map((part) => `.control ${part}`)
    .join(', ');
  const control =
    host?.querySelector<HTMLElement>(inControl) ?? host?.querySelector<HTMLElement>(CONTROLS);
  (control ?? cats.value?.querySelector<HTMLElement>('[aria-selected="true"]'))?.focus();
}

function remember(event: FocusEvent): void {
  const target = event.target as HTMLElement | null;
  held = target?.closest('[data-setting]')?.getAttribute('data-setting') ?? null;
}

async function recover(): Promise<void> {
  for (let step = 0; step < 3; step += 1) {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!state.open) return;
    if (!focusLost()) return;
    restoreFocus(held);
  }
}

function moveCategory(delta: 1 | -1): void {
  const ids = categories.value.map((item) => item.id);
  const next = stepCategory(ids, state.category, delta);
  void props.settings.setCategory(next);
}

watch(
  () => state.category,
  () => {
    if (cats.value?.contains(document.activeElement)) focusCategory();
  },
  { flush: 'post' },
);

function keydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;
  const action = settingsKey(event, {
    query: state.query,
    inSearch: target === search.value,
    inCategories: cats.value?.contains(target) === true,
    inSettings: main.value?.contains(target) === true,
    inField: isField(target),
    inText: isTextField(target),
  });
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  if (action.type === 'close') close();
  else if (action.type === 'clear-search') {
    props.settings.setQuery('');
    void nextTick(() => focusSearch());
  } else if (action.type === 'search') focusSearch();
  else if (action.type === 'undo') void props.settings.undo();
  else if (action.type === 'category') moveCategory(action.delta);
  else if (action.type === 'enter-settings') enterSettings();
  else if (action.type === 'leave-settings') focusCategory();
}

function pickCategory(id: SettingCategory): void {
  void props.settings.setCategory(id);
}

function changedCount(id: SettingCategory): string {
  const count = props.settings.rows().filter((row) => row.category === id && row.changed).length;
  return count ? String(count) : '';
}
</script>

<template>
  <dialog
    v-if="state.open"
    ref="dialog"
    class="settings"
    aria-label="Settings"
    data-testid="settings"
    @keydown="keydown"
    @focusin="remember"
    @focusout="recover"
    @mousedown="outside.press"
    @mouseup="outside.release"
    @cancel.prevent="escape"
  >
    <header class="head">
      <h1>Settings</h1>
      <div class="pages" role="tablist" aria-label="Page">
        <button
          type="button"
          role="tab"
          :aria-selected="state.page === null"
          data-testid="settings-page-global"
          @click="settings.setPage(null)"
        >
          Global
        </button>
        <button
          v-for="name in pages"
          :key="name"
          type="button"
          role="tab"
          :aria-selected="state.page === name"
          :data-testid="`settings-page-${name}`"
          @click="settings.setPage(name)"
        >
          {{ name }}
        </button>
      </div>
      <span class="grow" />
      <input
        ref="search"
        class="search"
        :value="state.query"
        aria-label="Search all settings"
        placeholder="Search, Ctrl+F"
        data-testid="settings-search"
        @input="settings.setQuery(($event.target as HTMLInputElement).value)"
      />
      <button type="button" class="close" data-testid="settings-close" @click="close">
        Esc to close
      </button>
    </header>

    <div class="body">
      <div
        ref="cats"
        class="cats"
        role="tablist"
        aria-label="Categories"
        aria-orientation="vertical"
      >
        <button
          v-for="item in categories"
          :key="item.id"
          type="button"
          role="tab"
          class="cat"
          :aria-selected="state.category === item.id"
          :tabindex="state.category === item.id ? 0 : -1"
          :data-cat="item.id"
          :data-testid="`settings-cat-${item.id}`"
          @click="pickCategory(item.id)"
        >
          <span>{{ item.label }}</span>
          <span class="count">{{ changedCount(item.id) }}</span>
        </button>
      </div>

      <div ref="main" class="main">
        <div v-if="broken" class="banner" role="alert" data-testid="settings-banner">
          <div>
            <div class="banner-title">
              {{ broken.file.path.split(/[\\/]/).pop()
              }}{{ broken.line ? `, line ${broken.line}` : '' }}: {{ broken.file.broken?.message }}
            </div>
            <div class="banner-note">
              Rucher keeps running on the last valid version. Editing here is off until the file is
              fixed.
            </div>
          </div>
          <button
            type="button"
            class="ghost"
            data-testid="settings-open-broken"
            @click="settings.openFile(broken.line)"
          >
            {{ broken.line ? `Open file at line ${broken.line}` : 'Open file' }}
          </button>
          <button type="button" class="ghost" data-testid="settings-check" @click="settings.load()">
            Check again
          </button>
        </div>

        <div class="title">
          <div>
            <h2>{{ category?.label ?? pageName }}</h2>
            <p>{{ category?.applies }}</p>
          </div>
          <button
            v-if="state.category !== 'interface' && !settings.frame()"
            type="button"
            class="ghost"
            data-testid="settings-open-file"
            @click="settings.openFile()"
          >
            Open file
          </button>
        </div>

        <p v-if="state.error" class="error" role="alert">{{ state.error }}</p>
        <p v-if="state.loading" class="muted">Loading…</p>

        <div v-if="showRows" class="rows" data-testid="settings-rows">
          <template v-for="(group, index) in groups" :key="index">
            <h3 v-if="group.title">{{ group.title }}</h3>
            <SettingRow
              v-for="row in group.rows"
              :key="row.key"
              :row="row"
              :settings="settings"
              :disabled="settings.locked() && row.category !== 'interface'"
              @reset="settings.reset(row.key)"
            />
          </template>
          <p v-if="state.query && rows.length === 0" class="muted" data-testid="settings-none">
            No setting matches “{{ state.query }}”. Esc clears the search.
          </p>
        </div>

        <EditorFrame
          v-else
          :items="frameItems"
          :selected="state.selected"
          :add-label="addLabel"
          empty="Nothing listed yet."
          :add="
            state.category === 'instructions' && state.page === null
              ? { group: 'Rules for every agent', label: 'New rule' }
              : null
          "
          @select="settings.select($event)"
          @add="state.category === 'instructions' ? settings.newRule() : settings.create()"
        >
          <template v-if="state.category === 'agents' && state.selected === 'default'">
            <SettingRow
              v-for="row in frameRows"
              :key="row.key"
              :row="row"
              :settings="settings"
              :disabled="settings.locked()"
              @reset="settings.reset(row.key)"
            />
          </template>
          <DefinitionEditor
            v-else-if="state.category === 'agents' || state.category === 'presets'"
            :settings="settings"
          >
            <SettingRow
              v-for="row in frameRows"
              :key="row.key"
              :row="row"
              :settings="settings"
              :disabled="settings.locked()"
              @reset="settings.reset(row.key)"
            />
          </DefinitionEditor>
          <InstructionsPane v-else-if="state.category === 'instructions'" :settings="settings" />
          <p v-else class="muted">
            The editor for this item comes later. The list is here so it can be reached.
          </p>
        </EditorFrame>
      </div>
    </div>

    <footer class="foot">
      <span role="status" data-testid="settings-status">
        {{ state.message || 'Every change is saved at once.' }}
        <button
          v-if="state.undo"
          type="button"
          class="link"
          data-testid="settings-undo"
          @mousedown="pressUndo"
          @keydown="pressed = null"
          @click="clickUndo"
        >
          Undo
        </button>
      </span>
      <span class="hint">↑ ↓ category · → into settings · Ctrl+F search · Esc close</span>
    </footer>
  </dialog>
</template>

<style scoped>
.settings {
  width: min(1240px, calc(100vw - 48px));
  height: min(900px, calc(100vh - 48px));
  max-width: none;
  max-height: none;
  padding: 0;
  border-radius: 16px;
  background: #17191c;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  padding: 8px 12px 8px 24px;
  background: var(--selected);
}
h1 {
  margin: 0;
  font-size: 18px;
}
.pages {
  display: flex;
  gap: 2px;
}
.pages button,
.cat,
.close {
  height: 44px;
  padding: 0 14px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-2);
}
.pages button[aria-selected='true'],
.cat[aria-selected='true'] {
  background: var(--panel-3);
  color: var(--fg-strong);
  font-weight: 600;
}
.grow {
  flex: 1 1 0;
}
.search {
  flex: 0 1 240px;
  height: 44px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--panel-3);
  padding: 0 12px;
}
.body {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
}
.cats {
  flex: 0 0 216px;
  padding: 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-right: 1px solid var(--border-strong);
  overflow-y: auto;
}
.cat {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
}
.count {
  font-size: var(--fs);
  font-weight: 400;
  color: var(--muted);
}
.main {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.banner {
  margin: 16px 24px 0;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid #a85a52;
  background: #2b1c1b;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
}
.banner-title {
  font-weight: 600;
  color: #f2a79f;
}
.banner-note {
  color: #d9c9c6;
  font-size: var(--fs-l);
}
.title {
  padding: 18px 24px 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-size: 22px;
}
.title p,
.muted {
  margin: 0;
  color: var(--muted);
  font-size: var(--fs-l);
}
.rows {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  padding: 0 24px 24px;
}
h3 {
  margin: 0;
  padding: 24px 0 4px;
  font-size: 16px;
  color: var(--fg-2);
}
.ghost {
  height: 44px;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: transparent;
}
.foot {
  border-top: 1px solid var(--border);
  padding: 6px 24px;
  min-height: 44px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 20px;
  font-size: var(--fs);
  color: var(--muted);
}
.link {
  border: 0;
  background: transparent;
  color: var(--fg-strong);
  text-decoration: underline;
}
.hint {
  margin-left: auto;
}
.error {
  margin: 8px 24px 0;
  color: var(--danger);
}
</style>
