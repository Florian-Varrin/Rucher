<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import type { SpecFolderView, SpecHolder, SpecLaunch } from '@rucher/protocol';
import { focusComposer } from '../chat/focus.ts';
import Markdown from '../chat/Markdown.vue';
import type { Platform } from '../platform/platform.ts';
import { clickOutside } from '../ui/outside.ts';
import type { SpecsAt } from '../shell/commands.ts';
import type { Specs } from './store.ts';

const props = defineProps<{
  specs: Specs;
  workspace: string | null;
  canLaunch: boolean;
  session?: string | null;
  platform?: Platform;
}>();
const state = props.specs.state;

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const shown = ref(false);
const outside = clickOutside(() => dialog.value?.close());

function focus(testid: string): void {
  dialog.value?.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.focus();
}

async function open(at?: SpecsAt): Promise<void> {
  if (!props.workspace || !dialog.value || dialog.value.open) return;
  dialog.value.showModal();
  shown.value = true;
  if (at) {
    // An entry left open hides the list.
    props.specs.back();
    await nextTick();
    focus('specs-path');
  }
  if (at?.to === 'attach') path.value = at.path;
  await props.specs.load(props.workspace);
  if (!at || at.to === 'attach') return;
  await nextTick();
  // Not once the user has gone elsewhere.
  if ((document.activeElement as HTMLElement | null)?.dataset.testid !== 'specs-path') return;
  focus(`specs-${at.to}`);
}

function closed(): void {
  shown.value = false;
  props.specs.hold(false);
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
  const open = props.platform?.openPage;
  await props.specs.show(folder, entry, open && ((file) => open(file)));
  if (!state.shown) return;
  await nextTick();
  dialog.value?.querySelector<HTMLElement>('[data-testid="specs-back"]')?.focus();
}

async function back(): Promise<void> {
  props.specs.back();
  await nextTick();
  opener?.focus();
}

async function writeIndex(spec: SpecLaunch): Promise<void> {
  if (props.session) await changed(props.specs.index(props.session, spec));
}

const path = ref('');
const chosen = ref<'session' | 'workspace'>('session');
const level = computed(() => (props.session ? chosen.value : 'workspace'));

const holderAt = (to: 'session' | 'workspace'): SpecHolder =>
  to === 'workspace' ? { level: to } : { level: to, session: props.session! };

async function attach(folder = path.value.trim()): Promise<void> {
  if (!folder) return;
  path.value = folder;
  await changed(
    props.specs.attachFolder(folder, holderAt(level.value)).then((attached) => {
      if (attached) path.value = '';
      return attached;
    }),
  );
}

async function browse(): Promise<void> {
  const folder = await props.platform?.pickFolder?.();
  if (folder) await attach(folder);
}

// One after the other: each attach reloads the list, which clears the error.
async function attachAll(folders: readonly string[], holder: SpecHolder): Promise<void> {
  const refused: string[] = [];
  for (const folder of folders) {
    if (!(await props.specs.attachFolder(folder, holder))) {
      refused.push(`${folder}: ${state.error}`);
    }
  }
  if (refused.length > 0) state.error = refused.join('\n');
}

let dropping = Promise.resolve();
const stopDrop = props.platform?.onDrop?.((paths) => {
  if (!shown.value) return;
  const holder = holderAt(level.value);
  dropping = dropping.then(() => attachAll(paths, holder));
});
onUnmounted(() => stopDrop?.());

// The desktop shell gives a drop's paths itself; a browser gives none.
function droppedInPage(): void {
  if (!props.platform?.onDrop) state.error = 'The browser gives no path: type the folder path.';
}

// The control used is gone once the list is read again.
async function changed(run: Promise<boolean>): Promise<void> {
  await run;
  await nextTick();
  if (!dialog.value?.contains(document.activeElement)) {
    focus('specs-path');
  }
}

function holderName(holder: SpecFolderView['holders'][number]): string {
  if (holder.level === 'workspace') return 'workspace';
  const session = `session ${holder.sessionName ?? holder.session}`;
  return holder.agent ? `agent ${holder.agent} (${session})` : session;
}

const isMarkdown = (file: string) => /\.(md|markdown)$/i.test(file);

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

// Nothing tells of a workspace folder changed elsewhere: coming back to the app reads it.
function returned(): void {
  if (shown.value) void props.specs.refresh();
}
onMounted(() => window.addEventListener('focus', returned));
onUnmounted(() => window.removeEventListener('focus', returned));

// A list read again may drop what held the focus.
watch(
  () => state.folders,
  async () => {
    if (!dialog.value?.contains(document.activeElement)) return;
    await nextTick();
    if (!dialog.value?.contains(document.activeElement)) focus('specs-path');
  },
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
    @dragover.prevent.stop
    @drop.prevent.stop="droppedInPage"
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
      <button
        v-if="state.create"
        type="button"
        class="ask"
        data-testid="specs-create"
        :disabled="!canLaunch"
        :title="canLaunch ? undefined : 'Pick a session that takes messages'"
        @click="writeIndex(state.create!)"
      >
        Create the index
      </button>
      <p v-if="state.started" role="status" data-testid="specs-started">
        {{ state.started }} launched: the index will wait for you.
      </p>

      <article v-if="state.shown" data-testid="specs-entry">
        <button type="button" class="link" data-testid="specs-back" @click="back">← back</button>
        <p class="muted path">
          {{ state.shown.file
          }}<template v-if="state.shown.revision !== null">
            · revision {{ state.shown.revision }}</template
          >
        </p>
        <Markdown v-if="isMarkdown(state.shown.file)" :text="state.shown.text" />
        <pre v-else class="plain">{{ state.shown.text }}</pre>
      </article>

      <!-- Kept mounted: coming back finds the fold state and the button left from. -->
      <!-- Rows that move under the pointer would take a click meant for another. -->
      <div
        v-show="!state.shown"
        data-testid="specs-list"
        @pointerenter="specs.hold(true)"
        @pointerleave="specs.hold(false)"
      >
        <form class="attach" data-testid="specs-attach" @submit.prevent="attach()">
          <input
            v-model="path"
            data-testid="specs-path"
            aria-label="Folder to attach"
            placeholder="Folder path (/… or ~/…), or drop a folder"
          />
          <button v-if="platform?.pickFolder" type="button" @click="browse">Browse…</button>
          <select
            :value="level"
            aria-label="Attach to"
            data-testid="specs-level"
            @change="chosen = ($event.target as HTMLSelectElement).value as typeof chosen"
          >
            <option value="session" :disabled="!session">This session</option>
            <option value="workspace">Workspace</option>
          </select>
          <button type="submit" :disabled="!path.trim()">Attach</button>
        </form>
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
          <p v-if="folder.revision !== null" class="muted">revision {{ folder.revision }}</p>
          <ul data-testid="specs-holders">
            <li v-for="holder in folder.holders" :key="holderName(holder)">
              <span>{{ holderName(holder) }}</span>
              <button
                v-if="holder.level !== 'workspace'"
                type="button"
                class="link"
                data-testid="specs-move"
                @click="changed(specs.move(folder, holder, holderAt('workspace')))"
              >
                move to workspace
              </button>
              <button
                v-if="session && (holder.session !== session || holder.agent)"
                type="button"
                class="link"
                data-testid="specs-move"
                @click="changed(specs.move(folder, holder, holderAt('session')))"
              >
                move to this session
              </button>
              <button
                type="button"
                class="link"
                data-testid="specs-detach"
                :aria-label="`Detach ${folder.path} from ${holderName(holder)}`"
                @click="changed(specs.detach(folder, holder))"
              >
                detach
              </button>
            </li>
          </ul>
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
            v-if="folder.regen"
            type="button"
            class="ask"
            data-testid="specs-regen"
            :disabled="!canLaunch"
            :title="canLaunch ? undefined : 'Pick a session that takes messages'"
            @click="writeIndex(folder.regen!)"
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
.attach {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 0;
}
.attach input {
  flex: 1;
  min-width: 14rem;
  font-family: var(--mono);
}
.plain {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--mono);
}
input:focus-visible,
select:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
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
