<script setup lang="ts" generic="Host">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { Registry } from '../shell/actions.ts';
import { clickOutside } from '../ui/outside.ts';
import type { GotoRow } from './goto.ts';
import { createPalette, type Row } from './results.ts';
import type { FoundSession } from './search.ts';

const props = defineProps<{
  open: boolean;
  registry: Registry<Host>;
  goto: readonly GotoRow[];
  recents: readonly string[];
  current?: string | null;
  // Narrows Go to to the dormant sessions.
  dormantOnly?: boolean;
  initial?: string;
  find?: (question: string, all: boolean) => Promise<FoundSession[]>;
}>();
const emit = defineEmits<{
  close: [];
  open: [session: string, report?: string];
  resume: [session: string];
  refused: [why: string];
  unlaunched: [session: string, line: string, why: string];
}>();

const palette = createPalette<Host>(() => props, {
  close: () => emit('close'),
  open: (session, report) => emit('open', session, report),
  resume: (session) => emit('resume', session),
  refused: (why) => emit('refused', why),
  unlaunched: (session, line, why) => emit('unlaunched', session, line, why),
});
const field = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);
const groups = palette.groups;
const outside = clickOutside(() => palette.escape());
const active = computed(() => palette.selected.value?.key);
const rowId = (key: string) => `palette-row-${key.replace(/\s/g, '-')}`;

watch(
  () => props.open,
  async (open) => {
    // Closed, nothing is asked of the server.
    if (!open) return palette.reset('');
    palette.reset(props.initial || (props.dormantOnly ? '@' : ''));
    await nextTick();
    field.value?.focus();
  },
  { immediate: true },
);
watch(
  () => (props.open ? active.value : undefined),
  () => list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }),
  { flush: 'post' },
);
onUnmounted(() => palette.stop());

const label = (row: Row) =>
  row.effect.type === 'run' && palette.state.armed === row.effect.line
    ? `${row.confirm}. Enter again to run it.`
    : row.label;
</script>

<template>
  <div
    v-if="open"
    class="backdrop"
    data-testid="palette"
    @mousedown="outside.press"
    @mouseup="outside.release"
  >
    <div class="palette" role="dialog" aria-label="Palette" @keydown="palette.key">
      <input
        ref="field"
        v-model="palette.state.text"
        data-testid="palette-query"
        role="combobox"
        aria-label="Find or run"
        aria-expanded="true"
        aria-controls="palette-list"
        :aria-activedescendant="active ? rowId(active) : undefined"
        :placeholder="dormantOnly ? 'Find a dormant session…' : 'Find or run anything…'"
        autocomplete="off"
        spellcheck="false"
      />
      <p v-if="palette.state.notice" class="note" role="alert" data-testid="palette-notice">
        {{ palette.state.notice }}
      </p>
      <div id="palette-list" ref="list" class="list" role="listbox" aria-label="Results">
        <div
          v-for="group in groups"
          :key="group.name ?? 'categories'"
          class="group"
          role="group"
          :aria-label="group.name ?? 'Categories'"
          :data-testid="`palette-group-${group.name ?? 'categories'}`"
        >
          <h3 v-if="group.name">{{ group.name }}</h3>
          <p v-if="group.note" class="note" role="status" data-testid="palette-note">
            {{ group.note }}
          </p>
          <div
            v-for="row in group.rows"
            :id="rowId(row.key)"
            :key="row.key"
            class="row"
            role="option"
            :aria-selected="row.key === active"
            :data-testid="`palette-${row.key}`"
          >
            <button
              type="button"
              class="pick"
              tabindex="-1"
              @mousedown.prevent
              @click="palette.pick(row)"
            >
              <span class="label">{{ label(row) }}</span>
              <span v-if="row.found" class="age" data-testid="palette-age">{{
                row.found.age
              }}</span>
              <span v-if="row.detail" class="detail">{{ row.detail }}</span>
              <kbd v-if="row.keys" data-testid="palette-keys">{{ row.keys }}</kbd>
            </button>
            <button
              v-if="row.resume"
              type="button"
              class="resume"
              tabindex="-1"
              title="Resume (Ctrl+Enter)"
              :data-testid="`palette-resume-${row.key}`"
              @mousedown.prevent
              @click="palette.pick(row, true)"
            >
              Resume
            </button>
          </div>
        </div>
      </div>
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
  align-items: flex-start;
  padding-top: 12vh;
  z-index: 20;
}
.palette {
  display: flex;
  flex-direction: column;
  width: min(40rem, 92vw);
  max-height: 72vh;
  background: var(--panel-2);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  padding: 8px;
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
.list {
  min-height: 0;
  overflow-y: auto;
}
.group {
  margin-top: 6px;
}
.group + .group {
  border-top: 1px solid var(--border);
}
h3 {
  margin: 8px 10px 2px;
  font-size: var(--fs-xs);
  font-weight: 600;
  color: var(--muted);
}
.note {
  margin: 4px 10px;
  font-size: var(--fs-s);
  color: var(--muted);
}
.row {
  display: flex;
  align-items: center;
  border-radius: 4px;
}
.row:hover {
  background: var(--hover);
}
.row[aria-selected='true'] {
  background: var(--selected);
}
button {
  all: unset;
  box-sizing: border-box;
  padding: 5px 10px;
  color: var(--fg-2);
  font-size: var(--fs);
  cursor: pointer;
}
.pick {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.row[aria-selected='true'] .pick {
  color: var(--fg);
}
.label {
  flex: none;
  max-width: 60%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-s);
  color: var(--muted);
}
.age {
  flex: none;
  font-size: var(--fs-xs);
  color: var(--muted);
}
.resume {
  flex: none;
  color: var(--accent);
}
kbd {
  margin-left: auto;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  color: var(--muted);
}
</style>
