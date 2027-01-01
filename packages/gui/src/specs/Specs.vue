<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  useTemplateRef,
  watch,
} from 'vue';
import type {
  SpecGroup,
  SpecGroupLine,
  SpecHolder,
  SpecLaunch,
  SpecLineAction,
  SpecPlace,
} from '@rucher/protocol';
import type { Layout } from '../layout/layout.ts';
import Splitter from '../layout/Splitter.vue';
import type { DropPoint, Platform } from '../platform/platform.ts';
import { carriesFiles } from '../references/paths.ts';
import type { SpecsAt } from '../shell/commands.ts';
import SpecLine from './SpecLine.vue';
import type { SpecDetached, Specs } from './store.ts';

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

const visible = computed(() => !props.away && !props.layout.hidden.right);
const seeAll = ref(false);
const unfolded = reactive(new Set<string>());
const busy = reactive(new Set<string>());

interface Gesture {
  line: SpecGroupLine;
  verb: 'Detach' | 'Move';
  send(confirm: boolean): Promise<SpecDetached>;
  done(outcome: SpecDetached): unknown;
}
const confirming = ref<{ key: string; agents: string[]; gesture: Gesture } | null>(null);

const UNDO_MS = 8000;
const toast = ref<{ text: string; back(): unknown } | null>(null);
let expiry: ReturnType<typeof setTimeout> | undefined;

const HEADINGS: Record<SpecGroup['id'], string> = {
  session: 'This session',
  workspace: 'Workspace',
  sessions: 'Other sessions',
  detached: 'Detached',
};
const heading = (group: SpecGroup) =>
  group.id === 'sessions' && !props.session ? 'Sessions' : HEADINGS[group.id];
const own = computed(() => (props.session ? 'session' : 'workspace'));
const groups = computed(() =>
  seeAll.value
    ? state.groups.filter((group) => group.lines.length > 0)
    : state.groups.filter((group) => group.id === own.value),
);
const empty = computed(() => groups.value.every((group) => group.lines.length === 0));

const count = computed(() => {
  const { summary } = state;
  if (!summary) return null;
  return props.session ? summary.attachedHere : summary.fromWorkspace;
});
const also = computed(() => {
  const { summary } = state;
  if (!props.session || seeAll.value || !summary) return '';
  const { fromWorkspace, detachedFromHere } = summary;
  return [
    fromWorkspace > 0 && `+ ${fromWorkspace} from workspace`,
    detachedFromHere > 0 && `${detachedFromHere} detached`,
  ]
    .filter(Boolean)
    .join(' · ');
});

const keyOf = ({ folder, indexFile, place, was }: SpecGroupLine) =>
  [folder, indexFile, place.level, place.session, place.agent, was !== undefined].join('\n');
const viewOf = (line: SpecGroupLine) =>
  line.was === undefined
    ? state.folders.find(
        (folder) => folder.path === line.folder && folder.indexFile === line.indexFile,
      )
    : undefined;

const holdsFocus = () => panel.value?.contains(document.activeElement) === true;

function focus(testid: string): boolean {
  const target = panel.value?.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  target?.focus();
  return !!target;
}

const home = () => focus(form.value ? 'specs-path' : 'specs-add');

const rowOf = (key: string) =>
  [...(panel.value?.querySelectorAll<HTMLElement>('[data-testid="specs-row"]') ?? [])].find(
    (row) => row.dataset.key === key,
  );

function focusRow(key: string, testid = 'specs-line'): boolean {
  const target = rowOf(key)?.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  target?.focus();
  return !!target;
}

// Not once the user has gone elsewhere.
const mayFocus = () => holdsFocus() || document.activeElement === document.body;

// A read hashes the files: none for a panel that shows nothing, and a folded one only counts.
function read(shown = false): void {
  const { workspace, specs } = props;
  if (!visible.value || props.offline || !workspace) return;
  if (folded.value) {
    void specs.count(workspace);
    return;
  }
  const known = state.workspace === workspace;
  if (known && state.loading) return;
  // `load` empties the refusal shown.
  if (known && (state.groups.length > 0 || state.error)) void specs.refresh(shown);
  else void specs.load(workspace);
}

props.specs.turn(props.workspace);
props.specs.seat(props.session ?? null);
// One watcher: the store takes the workspace and the session before anything is read of them.
watch(
  [() => props.workspace, () => props.session ?? null, onScreen, visible, () => props.offline],
  ([workspace, session, on], [was, before, wasOn]) => {
    const moved = workspace !== was || session !== before;
    if (moved) {
      props.specs.turn(workspace);
      props.specs.seat(session);
      seeAll.value = false;
      unfolded.clear();
      confirming.value = null;
      withdraw();
    }
    if (workspace !== was) {
      form.value = false;
      path.value = '';
    }
    // Unfolding by click puts the list under the pointer, which must not hold back the first read.
    read(moved || (on && !wasOn));
  },
);
watch(
  [onScreen, visible],
  ([on, seen]) => {
    props.specs.follow(on ? 'list' : seen ? 'count' : 'none');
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
  const fits = (action: SpecLineAction) =>
    at.to === 'detach' ? action === 'detach' : action.startsWith('moveTo');
  const first = (from: readonly SpecGroup[]) =>
    from.flatMap((group) => group.lines).find((line) => line.actions.some(fits));
  let found = first(groups.value);
  if (!found) {
    found = first(state.groups);
    if (found) seeAll.value = true;
  }
  if (found) {
    const key = keyOf(found);
    unfolded.add(key);
    confirming.value = null;
    await nextTick();
    if (focusRow(key, `specs-${at.to}`)) return;
  }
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
  if (!form.value) props.specs.dismiss();
  props.layout.specs.folded = false;
  await nextTick();
  home();
}

async function dismiss(): Promise<void> {
  form.value = false;
  props.specs.dismiss();
  await nextTick();
  home();
}

let opener: HTMLElement | null = null;

async function show(line: SpecGroupLine, entry: string, event: Event): Promise<void> {
  opener = event.target as HTMLElement;
  const openPage = props.platform?.openPage;
  const folder = { path: line.folder, indexFile: line.indexFile };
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

async function once(key: string, run: () => Promise<unknown>): Promise<void> {
  if (busy.has(key)) return;
  busy.add(key);
  try {
    await run();
  } finally {
    busy.delete(key);
  }
}

const writeIndex = (key: string, spec: SpecLaunch) =>
  once(key, async () => {
    if (props.session) await props.specs.index(props.session, spec);
  });

// What was asked in another place is said nowhere.
function asked(): () => boolean {
  const { workspace, session } = props;
  return () => props.workspace === workspace && props.session === session;
}

function withdraw(): void {
  clearTimeout(expiry);
  toast.value = null;
}

async function offer(text: string, back: () => unknown): Promise<void> {
  withdraw();
  toast.value = { text, back };
  expiry = setTimeout(() => {
    const held = document.activeElement?.closest('[data-testid="specs-toast"]');
    toast.value = null;
    if (held) void nextTick(home);
  }, UNDO_MS);
  await nextTick();
  if (mayFocus()) focus('specs-undo');
}

const lineAt = (line: SpecGroupLine, at: SpecPlace) =>
  state.groups
    .flatMap((group) => group.lines)
    .find(
      (other) =>
        other.was === undefined &&
        other.folder === line.folder &&
        other.indexFile === line.indexFile &&
        other.place.level === at.level &&
        other.place.session === at.session &&
        other.place.agent === at.agent,
    );

// The line a gesture brought back, or the panel's home when this view has none.
async function returnTo(line: SpecGroupLine, at: SpecPlace): Promise<void> {
  await nextTick();
  if (!mayFocus()) return;
  const found = lineAt(line, at);
  if (!found || !focusRow(keyOf(found))) home();
}

async function perform(gesture: Gesture, confirm = false): Promise<void> {
  const here = asked();
  const key = keyOf(gesture.line);
  const outcome = await gesture.send(confirm);
  if (!here()) return;
  if (typeof outcome === 'object' && 'agents' in outcome) {
    confirming.value = { key, agents: outcome.agents, gesture };
    unfolded.add(key);
    await nextTick();
    if (mayFocus()) focusRow(key, 'specs-keep');
    return;
  }
  if (confirming.value?.key === key) confirming.value = null;
  if (outcome) await gesture.done(outcome);
}

function detach(line: SpecGroupLine): Promise<void> {
  return perform({
    line,
    verb: 'Detach',
    send: (confirm) => props.specs.detach(line, confirm),
    done: (outcome) =>
      offer(`${line.name} detached`, async () => {
        // The line may spell the folder through a link that no longer resolves.
        const folder =
          typeof outcome === 'object' && 'folder' in outcome ? outcome.folder : line.folder;
        if (await props.specs.restoreAttachment({ ...line, folder })) {
          await returnTo(line, line.place);
        }
      }),
  });
}

function move(line: SpecGroupLine, to: 'session' | 'workspace'): Promise<void> {
  const target = holderAt(to);
  const moved = { ...line, place: target };
  const where = to === 'session' ? 'this session' : 'the workspace';
  return perform({
    line,
    verb: 'Move',
    send: (confirm) => props.specs.move(line, target, confirm),
    done: () =>
      offer(`${line.name} moved to ${where}`, () =>
        perform({
          line: moved,
          verb: 'Move',
          send: (confirm) => props.specs.move(moved, line.place, confirm),
          done: () => returnTo(line, line.place),
        }),
      ),
  });
}

async function reattach(line: SpecGroupLine): Promise<void> {
  const here = asked();
  const went = await props.specs.reattach(line);
  if (!went || !here()) return;
  // It would undo a detach already undone.
  withdraw();
  await returnTo(line, went);
}

async function forget(line: SpecGroupLine): Promise<void> {
  const here = asked();
  if (!(await props.specs.forget(line)) || !here()) return;
  await offer(`${line.name} removed from the list`, async () => {
    if (!(await props.specs.restore(line))) return;
    await nextTick();
    if (mayFocus() && !focusRow(keyOf(line))) home();
  });
}

const GESTURES: Record<SpecLineAction, (line: SpecGroupLine) => Promise<void>> = {
  moveToSession: (line) => move(line, 'session'),
  moveToWorkspace: (line) => move(line, 'workspace'),
  detach,
  reattach,
  remove: forget,
};

const act = (line: SpecGroupLine, action: SpecLineAction) =>
  once(`${keyOf(line)}\n${action}`, () => GESTURES[action](line));

function anyway(): void {
  const refused = confirming.value;
  if (refused) void once(`${refused.key}\nanyway`, () => perform(refused.gesture, true));
}

async function keep(line: SpecGroupLine): Promise<void> {
  const verb = confirming.value?.gesture.verb;
  confirming.value = null;
  await nextTick();
  const key = keyOf(line);
  if (!focusRow(key, verb === 'Move' ? 'specs-move' : 'specs-detach')) focusRow(key);
}

function toggleLine(line: SpecGroupLine): void {
  const key = keyOf(line);
  if (!unfolded.delete(key)) unfolded.add(key);
  else if (confirming.value?.key === key) confirming.value = null;
}

async function undo(): Promise<void> {
  const offered = toast.value;
  if (!offered) return;
  clearTimeout(expiry);
  await once('undo', async () => {
    await offered.back();
    if (toast.value !== offered) return;
    toast.value = null;
    await nextTick();
    if (document.activeElement === document.body) home();
  });
}

async function showAll(): Promise<void> {
  seeAll.value = true;
  await nextTick();
  focus('specs-all');
}

const holderAt = (to: 'session' | 'workspace'): SpecHolder =>
  to === 'workspace' ? { level: to } : { level: to, session: props.session! };

async function attach(folder = path.value.trim()): Promise<void> {
  if (!folder) return;
  const workspace = props.workspace!;
  const here = asked();
  path.value = folder;
  const attached = await props.specs.attachFolder(folder, holderAt(level.value), workspace);
  if (!here()) return;
  if (!attached) {
    form.value = true;
    return;
  }
  path.value = '';
  await nextTick();
  // An empty path disables the button, which may hold the focus a little longer.
  const active = document.activeElement;
  if (active === document.body || active?.matches(':disabled')) home();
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
  const here = asked();
  const refused: string[] = [];
  for (const folder of folders) {
    const attached = await props.specs.attachFolder(folder, holder, workspace);
    if (!attached && here()) refused.push(`${folder}: ${state.error}`);
  }
  if (refused.length === 0 || !here()) return;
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

onUnmounted(() => clearTimeout(expiry));

// Nothing tells of an index edited on disk: coming back to the app reads it.
function returned(): void {
  if (onScreen.value) void props.specs.refresh();
  else read();
}
onMounted(() => window.addEventListener('focus', returned));
onUnmounted(() => window.removeEventListener('focus', returned));

// A list read again may drop or move what held the focus.
watch([() => state.folders, () => state.groups, () => state.create], async () => {
  if (!holdsFocus()) return;
  const active = document.activeElement as HTMLElement;
  const key = active.closest<HTMLElement>('[data-testid="specs-row"]')?.dataset.key;
  const { testid } = active.dataset;
  await nextTick();
  if (document.activeElement !== document.body) return;
  if (!key || !focusRow(key, testid)) home();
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
          <span v-if="folded && count !== null" class="muted" data-testid="specs-count">
            {{ count }}
          </span>
        </button>
      </h2>
      <template v-if="!folded">
        <button
          type="button"
          class="button"
          data-testid="specs-all"
          :aria-pressed="seeAll"
          @click="seeAll = !seeAll"
        >
          See all
        </button>
        <button
          type="button"
          class="button"
          data-testid="specs-refresh"
          @click="workspace && specs.load(workspace)"
        >
          Refresh
        </button>
      </template>
      <button
        type="button"
        class="button add"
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
    <!-- Kept mounted: unfolding finds the form and the lines left open. -->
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
          @submit.prevent="once('attach', () => attach())"
          @keydown.esc.stop.prevent="dismiss"
        >
          <input
            v-model="path"
            class="folder"
            data-testid="specs-path"
            aria-label="Spec folder"
            placeholder="Path (/… or ~/…), or drop a folder here"
          />
          <div v-if="session" role="radiogroup" aria-label="Attach to" data-testid="specs-level">
            <label v-for="option in ['session', 'workspace'] as const" :key="option">
              <input v-model="chosen" type="radio" name="specs-level" :value="option" />
              {{ option === 'session' ? 'This session' : 'Workspace' }}
            </label>
          </div>
          <button
            type="submit"
            class="button primary"
            :disabled="!path.trim()"
            :aria-busy="busy.has('attach') || undefined"
          >
            Attach
          </button>
          <button v-if="platform?.pickFolder" type="button" class="button" @click="browse">
            Browse…
          </button>
          <button type="button" class="button" @click="dismiss">Cancel</button>
        </form>
        <p v-if="empty && state.groups.length === 0" class="muted" data-testid="specs-empty">
          {{ state.error ? '' : 'Reading…' }}
        </p>
        <p v-else-if="empty" class="muted" data-testid="specs-empty">
          No specs attached to {{ session ? 'this session' : 'this workspace' }}.
        </p>
        <section v-for="group in groups" :key="group.id" :data-testid="`specs-group-${group.id}`">
          <h4 v-if="seeAll">{{ heading(group) }}</h4>
          <SpecLine
            v-for="line in group.lines"
            :key="keyOf(line)"
            :line="line"
            :line-key="keyOf(line)"
            :view="viewOf(line)"
            :unfolded="unfolded.has(keyOf(line))"
            :elsewhere="group.id === 'sessions'"
            :confirming="
              confirming?.key === keyOf(line)
                ? { verb: confirming.gesture.verb, agents: confirming.agents }
                : null
            "
            :busy="busy"
            :can-launch="canLaunch"
            @toggle="toggleLine(line)"
            @act="(action) => act(line, action)"
            @anyway="anyway"
            @keep="keep(line)"
            @show="(entry, event) => show(line, entry, event)"
            @regen="writeIndex(`${keyOf(line)}\nregen`, viewOf(line)!.regen!)"
          />
        </section>
        <button
          v-if="also"
          type="button"
          class="also muted"
          data-testid="specs-also"
          @click="showAll"
        >
          <span>{{ also }}</span>
          <span aria-hidden="true">›</span>
        </button>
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
        class="button"
        data-testid="specs-create"
        :disabled="!canLaunch"
        :title="canLaunch ? undefined : 'Pick a session that takes messages'"
        :aria-busy="busy.has('create') || undefined"
        @click="writeIndex('create', state.create!)"
      >
        Create the index
      </button>
      <p v-if="state.started" role="status" data-testid="specs-started">
        {{ state.started }} launched: the index will wait for you.
      </p>
    </div>
    <div v-if="toast && !folded" class="toast" role="status" data-testid="specs-toast">
      <span>{{ toast.text }}</span>
      <button
        type="button"
        class="button"
        data-testid="specs-undo"
        :aria-busy="busy.has('undo') || undefined"
        @click="undo"
      >
        Undo
      </button>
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
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
}
h2 {
  flex: 1 0 auto;
  margin: 0;
  font-size: var(--fs-l);
}
.fold {
  width: 100%;
  padding: 2px 4px;
  border: 0;
  background: none;
  text-align: left;
  white-space: nowrap;
  font-weight: 600;
}
.button {
  padding: 3px 10px;
  border-color: var(--border-strong);
  white-space: nowrap;
}
.button:hover:not(:disabled) {
  border-color: var(--muted-2);
}
.primary {
  background: var(--fg);
  color: var(--panel);
}
.button[aria-pressed='true'] {
  background: var(--fg);
  color: var(--panel);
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
.notices .button {
  margin-top: 4px;
}
h4 {
  margin: 10px 0 6px;
  color: var(--muted);
  font-size: var(--fs-s);
  font-weight: 500;
}
p {
  margin: 4px 0;
}
.attach {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 0 8px;
}
.attach .folder {
  box-sizing: border-box;
  flex: 1 0 100%;
  min-width: 0;
  font-family: var(--mono);
}
.attach [role='radiogroup'] {
  display: flex;
  flex: 1 0 100%;
  gap: 12px;
}
.also {
  display: flex;
  justify-content: space-between;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  background: none;
}
.also:hover {
  color: var(--fg-strong);
}
.toast {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-top: 1px solid var(--border);
}
.toast span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.muted {
  color: var(--muted);
}
.error {
  color: var(--danger);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
button[aria-busy='true'] {
  opacity: 0.55;
  cursor: progress;
}
input:focus-visible,
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
