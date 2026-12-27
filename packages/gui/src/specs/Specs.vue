<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from 'vue';
import type { SpecFolderView } from '@rucher/protocol';
import { focusComposer } from '../chat/focus.ts';
import Markdown from '../chat/Markdown.vue';
import { clickOutside } from '../ui/outside.ts';
import type { Specs } from './store.ts';

const props = defineProps<{ specs: Specs; workspace: string | null; canAsk: boolean }>();
const emit = defineEmits<{ ask: [text: string] }>();
const state = props.specs.state;

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const shown = ref(false);
const outside = clickOutside(() => dialog.value?.close());

function open(): void {
  if (!props.workspace || !dialog.value || dialog.value.open) return;
  dialog.value.showModal();
  shown.value = true;
  void props.specs.load(props.workspace);
}

function closed(): void {
  shown.value = false;
  const active = document.activeElement;
  if (active === document.body || dialog.value?.contains(active)) void focusComposer();
}

// Escape leaves an open entry before it leaves the window.
function cancel(event: Event): void {
  if (!state.shown) return;
  event.preventDefault();
  void back();
}

let opener: HTMLElement | null = null;

async function show(folder: SpecFolderView, entry: string, event: Event): Promise<void> {
  opener = event.currentTarget as HTMLElement;
  await props.specs.show(folder, entry);
  await nextTick();
  dialog.value?.querySelector<HTMLElement>('[data-testid="specs-back"]')?.focus();
}

async function back(): Promise<void> {
  props.specs.back();
  await nextTick();
  opener?.focus();
}

function ask(request: string): void {
  dialog.value?.close();
  emit('ask', request);
}

function readers(change: SpecFolderView['changed'][number]): string {
  return change.readers
    .map((reader) => {
      const who = reader.agent ?? `the session ${reader.session}`;
      const job = reader.job ? ` (${reader.job})` : '';
      const at = reader.revision === null ? reader.readAt.slice(0, 10) : `rev ${reader.revision}`;
      return `${who}${job} read ${at}`;
    })
    .join(', ');
}

watch(
  () => props.workspace,
  () => dialog.value?.close(),
);

defineExpose({ open, shown });
</script>

<template>
  <dialog
    ref="dialog"
    class="window"
    aria-labelledby="specs-title"
    data-testid="specs-window"
    @close="closed"
    @cancel="cancel"
    @mousedown="outside.press"
    @mouseup="outside.release"
  >
    <section class="specs">
      <header>
        <h3 id="specs-title">Specs</h3>
        <button
          type="button"
          class="link"
          data-testid="specs-refresh"
          @click="workspace && specs.load(workspace)"
        >
          refresh
        </button>
        <button type="button" class="link" data-testid="specs-close" @click="dialog?.close()">
          close
        </button>
      </header>
      <p v-if="state.error" class="error" role="alert" data-testid="specs-error">
        {{ state.error }}
      </p>

      <article v-if="state.shown" data-testid="specs-entry">
        <button type="button" class="link" data-testid="specs-back" @click="back">← back</button>
        <p class="muted path">
          {{ state.shown.file
          }}<template v-if="state.shown.revision !== null">
            · revision {{ state.shown.revision }}</template
          >
        </p>
        <Markdown :text="state.shown.text" />
      </article>

      <!-- Kept mounted: coming back finds the fold state and the button left from. -->
      <div v-show="!state.shown" data-testid="specs-list">
        <p v-if="state.folders.length === 0" class="muted" data-testid="specs-empty">
          {{ state.loading ? 'Reading…' : 'No spec folder is attached.' }}
        </p>
        <section
          v-for="folder in state.folders"
          :key="`${folder.path}\n${folder.indexFile}`"
          class="folder"
          data-testid="specs-folder"
        >
          <h4 class="path">{{ folder.path }}</h4>
          <p class="muted">
            {{ folder.level }}
            <template v-if="folder.revision !== null">· revision {{ folder.revision }}</template>
          </p>
          <p v-if="folder.problem" class="error">{{ folder.problem }}</p>

          <template v-if="folder.changed.length > 0">
            <h5>Changed since read</h5>
            <ul data-testid="specs-changed">
              <li v-for="change in folder.changed" :key="change.ref">
                <button
                  v-if="folder.entries.some((entry) => entry.id === change.entry)"
                  type="button"
                  class="link"
                  @click="show(folder, change.entry, $event)"
                >
                  {{ change.ref }}
                </button>
                <span v-else>{{ change.ref }}</span>
                <span class="muted">{{ change.change }} · {{ readers(change) }}</span>
              </li>
            </ul>
          </template>

          <template v-if="folder.outdated.length > 0">
            <h5>Description may be out of date</h5>
            <ul data-testid="specs-outdated">
              <li v-for="id in folder.outdated" :key="id">
                <button type="button" class="link" @click="show(folder, id, $event)">
                  {{ id }}
                </button>
              </li>
            </ul>
          </template>

          <template v-if="folder.unlisted.length > 0">
            <h5>Not in the index</h5>
            <ul data-testid="specs-unlisted">
              <li v-for="file in folder.unlisted" :key="file">{{ file }}</li>
            </ul>
          </template>

          <template v-if="folder.problems.length > 0">
            <h5>Problems</h5>
            <ul data-testid="specs-problems">
              <li v-for="problem in folder.problems" :key="problem">{{ problem }}</li>
            </ul>
          </template>

          <details v-if="folder.entries.length > 0">
            <summary>All entries ({{ folder.entries.length }})</summary>
            <ul>
              <li v-for="entry in folder.entries" :key="entry.id">
                <button type="button" class="link" @click="show(folder, entry.id, $event)">
                  {{ entry.id }}
                </button>
                <span class="muted">{{ entry.description }}</span>
              </li>
            </ul>
          </details>

          <button
            v-if="folder.request"
            type="button"
            class="ask"
            data-testid="specs-regen"
            :disabled="!canAsk"
            :title="canAsk ? undefined : 'Pick a session that takes messages'"
            @click="ask(folder.request!)"
          >
            Regenerate these entries
          </button>
        </section>
      </div>
    </section>
  </dialog>
</template>

<style scoped>
.window {
  width: min(48rem, 92vw);
  max-height: 80vh;
  padding: 0;
  border-radius: 14px;
}
.specs {
  padding: 16px 18px;
  font-size: var(--fs-l);
  color: var(--fg);
}
header {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
h3,
h5 {
  margin: 0 0 4px;
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
h3 {
  flex: 1;
}
h5 {
  margin-top: 8px;
}
h4 {
  margin: 0;
  font-size: var(--fs);
}
.path {
  font-family: var(--mono);
  overflow-wrap: anywhere;
}
.folder {
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
p {
  margin: 4px 0;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 2px 0;
}
details {
  margin-top: 8px;
}
summary {
  cursor: pointer;
  color: var(--fg-2);
}
.muted {
  color: var(--muted);
}
.error {
  color: var(--danger);
  white-space: pre-wrap;
}
.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-family: var(--mono);
  font-size: var(--fs-s);
}
.ask {
  margin-top: 8px;
  padding: 3px 10px;
}
button:focus-visible,
summary:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
