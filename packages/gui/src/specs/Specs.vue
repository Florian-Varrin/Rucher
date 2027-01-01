<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import type { SpecFolderView, SpecHolder, SpecLaunch } from '@rucher/protocol';
import type { Layout } from '../layout/layout.ts';
import Splitter from '../layout/Splitter.vue';
import type { DropPoint, Platform } from '../platform/platform.ts';
import { carriesFiles } from '../references/paths.ts';
import type { SpecsAt } from '../shell/commands.ts';
import type { Specs } from './store.ts';

const props = defineProps<{
  specs: Specs;
  layout: Layout;
  workspace: string | null;
  canLaunch: boolean;
  session?: string | null;
  platform?: Platform;
  // No workspace is open: the panel is off screen.
  away?: boolean;
  offline?: boolean;
}>();
const state = props.specs.state;

const panel = useTemplateRef<HTMLElement>('panel');
const folded = computed(() => props.layout.specs.folded);
const onScreen = computed(() => !props.away && !props.layout.hidden.right && !folded.value);
const form = ref(false);
const path = ref('');
const chosen = ref<'session' | 'workspace'>('session');
const level = computed(() => (props.session ? chosen.value : 'workspace'));

const holdsFocus = () => panel.value?.contains(document.activeElement) === true;

function focus(testid: string): boolean {
  const target = panel.value?.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  target?.focus();
  return !!target;
}

const home = () => focus(form.value ? 'specs-path' : 'specs-add');

// A read hashes the files: none for a panel that shows nothing.
function read(shown = false): void {
  const { workspace, specs } = props;
  if (!onScreen.value || props.offline || !workspace) return;
  const known = state.workspace === workspace;
  if (known && state.loading) return;
  // `load` empties the refusal shown.
  if (known && (state.folders.length > 0 || state.error)) void specs.refresh(shown);
  else void specs.load(workspace);
}

// Unfolding by click puts the list under the pointer, which must not hold back the first read.
watch([onScreen, () => props.offline, () => props.workspace], ([on], [was]) => read(on && !was));
watch(
  onScreen,
  (on) => {
    props.specs.follow(on);
    // A list taken off screen gets no `pointerleave`.
    if (!on) props.specs.hold(false);
  },
  { immediate: true },
);
onMounted(() => read());

async function open(at?: SpecsAt): Promise<void> {
  const { workspace, layout } = props;
  if (!workspace) return;
  layout.hidden.right = false;
  layout.specs.folded = false;
  if (at?.to === 'attach') {
    form.value = true;
    path.value = at.path;
  }
  const loaded = props.specs.load(workspace);
  await nextTick();
  if (!at) focus('specs-refresh');
  else focus(at.to === 'attach' ? 'specs-path' : 'specs-toggle');
  await loaded;
  if (!at || at.to === 'attach') return;
  await nextTick();
  // Not once the user has gone elsewhere.
  if ((document.activeElement as HTMLElement | null)?.dataset.testid !== 'specs-toggle') return;
  if (focus(`specs-${at.to}`)) return;
  form.value = true;
  await nextTick();
  focus('specs-path');
}

function toggle(): void {
  if (!folded.value && holdsFocus()) focus('specs-toggle');
  props.layout.specs.folded = !folded.value;
}

async function add(): Promise<void> {
  form.value = folded.value || !form.value;
  props.layout.specs.folded = false;
  await nextTick();
  home();
}

async function dismiss(): Promise<void> {
  form.value = false;
  await nextTick();
  home();
}

let opener: HTMLElement | null = null;

async function show(folder: SpecFolderView, entry: string, event: Event): Promise<void> {
  opener = event.currentTarget as HTMLElement;
  const openPage = props.platform?.openPage;
  await props.specs.show(folder, entry, openPage && ((file) => openPage(file)));
}

// Back from the reading window, to the line it was opened from.
watch(
  () => state.shown,
  async (shown, before) => {
    if (shown || !before) return;
    await nextTick();
    const active = document.activeElement;
    if (active !== document.body && !active?.closest('[data-testid="specs-window"]')) return;
    if (opener?.isConnected) opener.focus();
    else home();
  },
);

async function writeIndex(spec: SpecLaunch): Promise<void> {
  if (props.session) await props.specs.index(props.session, spec);
}

const holderAt = (to: 'session' | 'workspace'): SpecHolder =>
  to === 'workspace' ? { level: to } : { level: to, session: props.session! };

async function attach(folder = path.value.trim()): Promise<void> {
  if (!folder) return;
  const workspace = props.workspace!;
  path.value = folder;
  const attached = await props.specs.attachFolder(folder, holderAt(level.value), workspace);
  if (props.workspace !== workspace) return;
  if (attached) path.value = '';
  else form.value = true;
}

async function browse(): Promise<void> {
  const { workspace } = props;
  const folder = await props.platform?.pickFolder?.();
  if (folder && props.workspace === workspace) await attach(folder);
}

// One after the other: each attach reloads the list, which clears the error.
async function attachAll(
  folders: readonly string[],
  holder: SpecHolder,
  workspace: string,
): Promise<void> {
  const refused: string[] = [];
  for (const folder of folders) {
    const attached = await props.specs.attachFolder(folder, holder, workspace);
    if (!attached && props.workspace === workspace) refused.push(`${folder}: ${state.error}`);
  }
  if (refused.length === 0 || props.workspace !== workspace) return;
  state.error = refused.join('\n');
  form.value = true;
}

function takesDrop(at?: DropPoint): boolean {
  return !!at && panel.value?.contains(document.elementFromPoint(at.x, at.y)) === true;
}

let dropping = Promise.resolve();
const stopDrop = props.platform?.onDrop?.((paths, at) => {
  const { workspace } = props;
  if (!workspace || !takesDrop(at)) return;
  props.layout.specs.folded = false;
  const holder = holderAt(level.value);
  dropping = dropping.then(async () => {
    // A folded panel may not have read this workspace yet.
    if (state.workspace !== workspace && props.workspace === workspace) {
      await props.specs.load(workspace);
    }
    await attachAll(paths, holder, workspace);
  });
});
onUnmounted(() => stopDrop?.());

function draggedOver(event: DragEvent): void {
  if (!carriesFiles(event.dataTransfer)) return;
  event.preventDefault();
  event.stopPropagation();
}

// The desktop shell gives a drop's paths itself; a browser gives none.
function droppedInPage(event: DragEvent): void {
  if (!carriesFiles(event.dataTransfer)) return;
  draggedOver(event);
  if (props.platform?.onDrop) return;
  props.layout.specs.folded = false;
  form.value = true;
  state.error = 'The browser gives no path: type the folder path.';
}

function holderName(holder: SpecFolderView['holders'][number]): string {
  if (holder.level === 'workspace') return 'workspace';
  const session = `session ${holder.sessionName ?? holder.session}`;
  return holder.agent ? `agent ${holder.agent} (${session})` : session;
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

props.specs.turn(props.workspace);
watch(
  () => props.workspace,
  (workspace) => {
    props.specs.turn(workspace);
    form.value = false;
    path.value = '';
  },
);

// Nothing tells of an index edited on disk: coming back to the app reads it.
function returned(): void {
  if (onScreen.value) void props.specs.refresh();
}
onMounted(() => window.addEventListener('focus', returned));
onUnmounted(() => window.removeEventListener('focus', returned));

// A list read again may drop what held the focus.
watch([() => state.folders, () => state.create], async () => {
  if (!holdsFocus()) return;
  await nextTick();
  if (document.activeElement === document.body) home();
});

defineExpose({ open, takesDrop, reading: computed(() => state.shown !== null) });
</script>

<template>
  <section
    ref="panel"
    class="specs"
    :class="{ folded }"
    :style="folded ? undefined : { height: `${layout.specs.height}px` }"
    aria-label="Specs"
    data-testid="specs-panel"
    @dragover="draggedOver"
    @drop="droppedInPage"
  >
    <Splitter
      v-show="!folded"
      :layout="layout"
      side="specs"
      label="Resize the specs panel"
      :shown="() => panel?.offsetHeight ?? 0"
    />
    <header>
      <h2>
        <button
          type="button"
          class="fold"
          data-testid="specs-toggle"
          :aria-expanded="!folded"
          @mousedown.prevent
          @click="toggle"
        >
          <span aria-hidden="true">{{ folded ? '▸' : '▾' }}</span> Specs
        </button>
      </h2>
      <button
        v-if="!folded"
        type="button"
        class="link"
        data-testid="specs-refresh"
        @click="workspace && specs.load(workspace)"
      >
        refresh
      </button>
      <button
        type="button"
        class="add"
        data-testid="specs-add"
        aria-label="Attach a spec folder"
        title="Attach a spec folder"
        :aria-expanded="form && !folded"
        @mousedown.prevent
        @click="add"
      >
        +
      </button>
    </header>
    <!-- Kept mounted: unfolding finds the form and the entries left open. -->
    <div v-show="!folded" class="body">
      <!-- Rows that move under the pointer would take a click meant for another. -->
      <div
        data-testid="specs-list"
        @pointerenter="specs.hold(true)"
        @pointerleave="specs.hold(false)"
      >
        <form
          v-show="form"
          class="attach"
          data-testid="specs-attach"
          @submit.prevent="attach()"
          @keydown.esc.stop.prevent="dismiss"
        >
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
                @click="specs.move(folder, holder, holderAt('workspace'))"
              >
                move to workspace
              </button>
              <button
                v-if="session && (holder.session !== session || holder.agent)"
                type="button"
                class="link"
                data-testid="specs-move"
                @click="specs.move(folder, holder, holderAt('session'))"
              >
                move to this session
              </button>
              <button
                type="button"
                class="link"
                data-testid="specs-detach"
                :aria-label="`Detach ${folder.path} from ${holderName(holder)}`"
                @click="specs.detach(folder, holder)"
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
    </div>
    <!-- Outside what scrolls to stay in view, and below it so no row moves. -->
    <div
      v-show="!folded && (state.error || state.create || state.started)"
      class="notices"
      data-testid="specs-notices"
    >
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
    </div>
  </section>
</template>

<style scoped>
.specs {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-height: 40px;
  background: var(--panel);
  font-size: var(--fs);
  color: var(--fg);
}
/* Unfolded, the splitter draws the line. */
.specs.folded {
  flex: none;
  border-top: 1px solid var(--border);
}
header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
}
h2 {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: var(--fs-l);
}
.fold,
.add {
  border: 0;
  background: none;
}
.fold {
  width: 100%;
  padding: 2px 4px;
  text-align: left;
  white-space: nowrap;
  font-weight: 600;
}
.add {
  padding: 0 6px;
  color: var(--muted);
  font-size: var(--fs-title);
  line-height: 1;
}
.add:hover {
  color: var(--fg-strong);
}
.body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 0 12px 12px;
}
.notices {
  box-sizing: border-box;
  flex: 0 1 auto;
  min-height: 0;
  max-height: 50%;
  overflow: auto;
  padding: 4px 12px 8px;
  border-top: 1px solid var(--border);
}
.notices .ask {
  margin-top: 4px;
}
h5 {
  margin: 8px 0 4px;
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
h4 {
  margin: 0;
  font-size: var(--fs);
}
.path,
li {
  overflow-wrap: anywhere;
}
.path {
  font-family: var(--mono);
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
  gap: 2px 8px;
  padding: 2px 0;
}
.attach {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 0 8px;
}
.attach input {
  box-sizing: border-box;
  flex: 1 0 100%;
  min-width: 0;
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
  overflow-wrap: anywhere;
}
.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-family: var(--mono);
  font-size: var(--fs-s);
  text-align: left;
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
