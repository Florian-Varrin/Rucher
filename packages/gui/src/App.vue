<script setup lang="ts">
import type { PendingItem } from '@rucher/protocol';
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { focusComposer } from './chat/focus.ts';
import { isLineToggle } from './chat/folds.ts';
import Chat from './chat/Chat.vue';
import { createChat, threadKey } from './chat/store.ts';
import LaunchProposal from './launch/LaunchProposal.vue';
import { createLauncher } from './launch/store.ts';
import Palette from './palette/Palette.vue';
import Settings from './settings/Settings.vue';
import { createSettings } from './settings/store.ts';
import { times } from './chat/times.ts';
import { vimStore } from './ui/vim.ts';
import { type GotoRow, gotoRows } from './palette/goto.ts';
import { agentRecent, createRecents, recording, sessionRecent } from './palette/recents.ts';
import { foundSessions } from './palette/search.ts';
import { createLayout, leaveSide } from './layout/layout.ts';
import Splitter from './layout/Splitter.vue';
import { currentPlatform } from './platform/index.ts';
import { openLaunchProposal } from './desk/actions.ts';
import { createSeries } from './item/store.ts';
import JobDoneDialog from './desk/JobDoneDialog.vue';
import JobsPanel from './desk/JobsPanel.vue';
import { createDesk } from './desk/store.ts';
import { createReferences } from './references/store.ts';
import SpecEntry from './specs/SpecEntry.vue';
import SpecsPanel from './specs/Specs.vue';
import { createSpecs } from './specs/store.ts';
import StatusLine from './shell/StatusLine.vue';
import TopBar from './shell/TopBar.vue';
import ContextMenu from './ui/ContextMenu.vue';
import VersionGate from './shell/VersionGate.vue';
import DataBand from './shell/DataBand.vue';
import { offered } from './shell/actions.ts';
import { COMMANDS, dispatch, isTyping, keepPage, keysOf, listed } from './shell/commands.ts';
import { createHost } from './shell/host.ts';
import { createMachine } from './shell/machine.ts';
import MachineGauge from './shell/MachineGauge.vue';
import Modal from './modal/Modal.vue';
import { createModal } from './modal/store.ts';
import { createNotice } from './shell/notice.ts';
import { followOpening } from './shell/opening.ts';
import { createSaveUnsent } from './shell/save-unsent.ts';
import { createPresets, launchPreset, presetsOf } from './shell/presets.ts';
import Tree from './tree/Tree.vue';
import { OPEN_AGENT } from './chat/thread.ts';
import { OPEN_WINDOWS, openWindows } from './ui/windows.ts';
import { treeOf, waitingIn } from './tree/tree.ts';
import { createWorkspaces } from './workspaces/store.ts';
import WorkspaceTabs from './workspaces/WorkspaceTabs.vue';

const chat = createChat();
const launcher = createLauncher((session, proposal) =>
  desk.dismissProposal(session, proposal).catch((error: unknown) => {
    notice.show(`Not dismissed: ${(error as Error).message}`);
    throw error;
  }),
);
const references = createReferences();
const presets = createPresets();
const specs = createSpecs();
const machine = createMachine();
const layout = createLayout();
const settings = createSettings(
  { vim: vimStore, layout, times },
  currentPlatform().openFile?.bind(currentPlatform()),
);
const desk = createDesk(currentPlatform(), {
  attach: (client) => {
    chat.attach(client);
    launcher.attach(client);
    references.attach(client);
    presets.attach(client);
    specs.attach(client);
    settings.attach(client);
    machine.attach(client);
  },
});
const modal = createModal();
const notice = createNotice();
const sessionOf = (session: string) =>
  treeOf(state)
    .flatMap((item) => item.sessions)
    .find((item) => item.id === session);
const series = createSeries({
  desk,
  chat,
  notice,
  composing: () => chat.field.text !== '',
  items: (session) => waitingIn(desk.state, session),
  aside: (session) => sessionOf(session)?.aside ?? [],
  entries: (session) => sessionOf(session)?.entries ?? [],
  storage: globalThis.localStorage,
});
const state = desk.state;
const saveUnsent = createSaveUnsent({
  chat,
  series,
  launcher,
  jobDone: state.jobDone,
  sessions: () => treeOf(state).flatMap((item) => item.sessions),
});
const paletteOpen = ref(false);
const dormantOnly = ref(false);
const paletteQuery = ref('');
const paletteRecents = ref<string[]>([]);
provide(
  OPEN_WINDOWS,
  openWindows(
    modal,
    paletteOpen,
    launcher,
    () => chatView.value?.referencesOpen === true || specs.state.shown !== null,
    () => settings.state.open || machine.state.open,
    (at) => specs.state.shown !== null || specsView.value?.takesDrop(at) === true,
  ),
);
provide(OPEN_AGENT, openAgent);
const recents = createRecents();
const workspaces = createWorkspaces(desk);
const workspace = computed(() => {
  if (workspaces.active.value) return workspaces.active.value;
  const views = state.snapshot?.workspaces;
  const selected = views?.find((view) =>
    view.sessions.some((item) => item.id === state.selected?.session),
  );
  return (selected ?? views?.[0])?.workspace ?? null;
});
async function findSessions(question: string, all: boolean) {
  const result = await desk.find({
    question,
    ...(all || !workspace.value ? { all: true } : { workspace: workspace.value }),
  });
  return foundSessions(result);
}

function unlaunched(session: string, line: string, why: string): void {
  void chat.unlaunched({ session, agent: null }, line, why);
}

function openPalette(dormant = false, query = ''): void {
  dormantOnly.value = dormant;
  paletteQuery.value = query;
  paletteRecents.value = recents.list();
  paletteOpen.value = true;
}

function reveal(session: string): void {
  workspaces.reveal({ session, agent: null });
}

function resumeFound(session: string): void {
  reveal(session);
  desk.resumeSession(session).catch(fail);
}

function openFound(session: string, report?: string): void {
  reveal(session);
  if (report) modal.open({ type: 'report', session, agent: report });
}
const chatView = ref<InstanceType<typeof Chat> | null>(null);
const treeView = ref<InstanceType<typeof Tree> | null>(null);
const specsView = ref<InstanceType<typeof SpecsPanel> | null>(null);
const jobsView = ref<InstanceType<typeof JobsPanel> | null>(null);
const modalView = ref<InstanceType<typeof Modal> | null>(null);

const selectedSession = computed(() =>
  treeOf(state)
    .flatMap((item) => item.sessions)
    .find((item) => item.id === state.selected?.session),
);
const served = computed(() => (selectedSession.value?.served === true ? state.selected : null));
const selectedThread = computed(() =>
  state.selected ? chat.threads[threadKey(state.selected)] : undefined,
);
const openedItem = computed(() => {
  const current = series.state;
  if (current.session !== selectedSession.value?.id) return undefined;
  return current.item ?? undefined;
});
const unsaved = computed(() => modal.unsaved(selectedSession.value?.id));
const unsavedItem = computed(() => {
  const session = selectedSession.value?.id;
  const about = openedItem.value?.detail;
  return session && about?.type === 'plan' ? modal.pending(session, about.agent) : undefined;
});
watch(
  () => modal.state.saved,
  (saved) => saved && series.saved(saved.session, saved.agent, saved.version, saved.base),
);
// What Ctrl+O reads: the open item's detail, else an unsaved plan edit.
const readable = computed(() => {
  const session = selectedSession.value?.id;
  if (!session) return undefined;
  const about = openedItem.value?.detail;
  if (about && about.type !== 'raw') return { type: about.type, session, agent: about.agent };
  const edit = unsaved.value;
  return edit ? { type: 'plan' as const, session, agent: edit.agent } : undefined;
});
const sessionsOfWorkspace = computed(() =>
  (treeOf(state).find((item) => item.name === workspace.value)?.sessions ?? []).filter(
    (item) => item.age === 'recent' || item.age === 'past',
  ),
);

function fail(error: unknown): void {
  state.error = (error as Error).message;
}

const { host, open } = createHost({
  desk,
  chat,
  launcher,
  references,
  series,
  modal,
  notice,
  layout,
  workspaces,
  workspace: () => workspace.value,
  session: () => selectedSession.value,
  sessions: () => sessionsOfWorkspace.value,
  openedItem: () => openedItem.value,
  readable: () => readable.value,
  palette: {
    isOpen: () => paletteOpen.value,
    toggle() {
      if (paletteOpen.value) paletteOpen.value = false;
      else openPalette();
    },
  },
  settings: {
    isOpen: () => settings.state.open,
    toggle() {
      void settings.toggle();
    },
  },
  chatView: () => chatView.value,
  specs: () => specsView.value,
  tree: () => treeView.value,
  jobs: () => jobsView.value,
  machine,
});
const offeredPresets = computed(() =>
  presetsOf(presets.state.listed, COMMANDS, served.value !== null),
);
const recorded = recording(COMMANDS, recents);
const registry = {
  get commands() {
    return offered(recorded, host);
  },
  host,
  presets: {
    get list() {
      return offeredPresets.value;
    },
    ready: () => presets.ready(),
    launch: (name: string, mission: string, message?: string) =>
      launchPreset(desk, notice, served.value!.session, name, mission, message),
  },
};

function goToJob(key: string): void {
  layout.hidden.right = false;
  void nextTick(() => jobsView.value?.focus(key));
}

const goto = computed((): GotoRow[] => {
  if (!paletteOpen.value) return [];
  return gotoRows({
    tree: treeOf(state),
    opened: workspaces.opened.value,
    current: state.selected?.session ?? null,
    places: listed(COMMANDS, host)
      .filter((command) => command.namespace === undefined)
      .map((command) => ({
        id: command.id,
        label: command.label!,
        keys: keysOf(command),
        run: () => void command.run(host, ''),
      })),
    session: reveal,
    resume: resumeFound,
    job: goToJob,
    agent(session, name) {
      reveal(session);
      modal.open({ type: 'thread', session, agent: name });
    },
  });
});

watch(
  () => state.selected?.session,
  (session) => session && recents.record(sessionRecent(session)),
);
watch(
  () => modal.state.view,
  (view) => view?.type === 'thread' && recents.record(agentRecent(view.session, view.agent)),
);

function editProposal(item: PendingItem): void {
  const session = selectedSession.value;
  const proposal = session?.view?.proposals.find((one) => `proposal:${one.id}` === item.id);
  if (!session || !proposal) return;
  series.leave();
  void openLaunchProposal(desk, launcher, session.id, proposal);
}

watch(
  () => JSON.stringify([selectedSession.value?.pending, selectedSession.value?.aside]),
  () => {
    if (series.state.session === selectedSession.value?.id) series.sync();
    else series.forgetOutdated();
  },
);
// What is read, like what is answered, belongs to the session in view.
watch(
  () => state.selected?.session,
  (session) => {
    if (session !== series.state.session) series.leave();
    if (modal.state.view && modal.state.view.session !== session) modal.close();
  },
);
watch(
  () => series.state.item?.id,
  (current, before) => {
    if (!current && before) {
      void focusComposer();
    }
  },
);

function openAgent(name: string): void {
  const session = state.selected?.session;
  if (session) modal.open({ type: 'thread', session, agent: name });
}

function openPlan(agent: string): void {
  const session = selectedSession.value?.id;
  if (session) modal.open({ type: 'plan', session, agent });
}

function openJob(job: number): void {
  const session = selectedSession.value?.id;
  if (session) modal.open({ type: 'job', session, agent: '', job });
}

// The button goes once the gauge drops.
function compactFromStatus(): void {
  host.compact();
  returnFocus();
}

// The element the modal opened from is gone.
function returnFocus(): void {
  if (openedItem.value) chatView.value?.focusItem();
  else void focusComposer();
}

function returnFromJobDone(job: number | undefined): void {
  if (modal.state.view) return modalView.value?.focus();
  if (job === undefined) returnFocus();
  else goToJob(String(job));
}

// A command that moves the focus keeps it: it may take some ticks to do so.
watch(paletteOpen, (open) => {
  if (open) return;
  setTimeout(() => {
    if (document.activeElement === document.body) returnFocus();
  });
});

watch(
  () => [selectedSession.value?.name, state.testData?.folder] as const,
  ([name, folder]) =>
    desk.platform.setTitle?.([name ?? 'Rucher', folder].filter(Boolean).join(' · ')),
);

watch(
  () => [state.connection, workspace.value] as const,
  ([connection, name]) => {
    if (connection !== 'open') return;
    void launcher.load(name || null);
    void presets.load(name || null);
  },
  { immediate: true },
);

function onKey(event: KeyboardEvent): void {
  // A selected line takes Ctrl+O for itself.
  if (isLineToggle(event)) return;
  const command = dispatch(COMMANDS, event, host, {
    // Letters and digits belong to the open item, not to the app.
    typing:
      isTyping(event.target) ||
      (event.target as Element | null)?.closest?.('[data-testid="item-dock"]') != null,
    modal: paletteOpen.value || document.querySelector('dialog[open]') !== null,
  });
  if (command) event.stopPropagation();
}

for (const side of ['left', 'right'] as const) {
  watch(
    () => layout.hidden[side],
    (hidden) => {
      if (hidden) leaveSide(side, document);
    },
  );
}

followOpening(state, {
  shown: [() => modal.state.view, () => series.state.item?.id],
  close: () => modal.close(),
  reveal: (session) => workspaces.reveal({ session, agent: null }),
  open: (item) => void nextTick(() => open(item)),
});

onMounted(() => {
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keydown', keepPage);
  void desk.start();
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('keydown', keepPage);
  desk.stop();
});
</script>

<template>
  <div class="app">
    <DataBand :notice="state.testData?.notice" />
    <TopBar :connection="state.connection">
      <template #tabs>
        <WorkspaceTabs :workspaces="workspaces" />
      </template>
      <template #actions>
        <LaunchProposal :desk="desk" :chat="chat" :launcher="launcher" :notice="notice" />
        <MachineGauge :desk="desk" :machine="machine" :settings="settings" />
      </template>
    </TopBar>
    <VersionGate :desk="desk" :save-unsent="saveUnsent" />
    <p v-if="state.error" class="error" role="alert" data-testid="error">{{ state.error }}</p>
    <p v-if="state.warning" class="warning" role="status" data-testid="warning">
      {{ state.warning }}
    </p>
    <div
      v-if="!workspaces.active.value && workspaces.state.loaded"
      class="empty"
      data-testid="no-workspace"
    >
      <p>No workspace open</p>
      <ul v-if="workspaces.known.value.length > 0">
        <li v-for="name in workspaces.known.value" :key="name">
          <button
            type="button"
            :data-testid="`reopen-${name}`"
            @click="
              workspaces.open(name);
              workspaces.activate(name);
            "
          >
            {{ name }}
          </button>
        </li>
      </ul>
    </div>
    <div v-show="workspaces.active.value" class="panels">
      <div
        v-show="!layout.hidden.left"
        class="panel column"
        :style="{ width: `${layout.widths.left}px` }"
        data-testid="panel-left"
      >
        <div class="sessions">
          <Tree
            ref="treeView"
            :desk="desk"
            :chat="chat"
            :workspace="workspaces.active.value ?? ''"
            @palette="openPalette"
          />
        </div>
      </div>
      <Splitter v-show="!layout.hidden.left" :layout="layout" side="left" label="Resize the tree" />
      <main class="center" data-testid="panel-center">
        <div class="stage">
          <Chat
            ref="chatView"
            :series="series"
            :unsaved="unsaved?.agent"
            :unsaved-item="unsavedItem"
            :modal="modal"
            @edit="editProposal"
            @detail="host.openDetail"
            @plan="host.openDetail"
            @pending="open()"
            :desk="desk"
            :chat="chat"
            :launcher="launcher"
            :references="references"
            :actions="registry"
          >
            <template #lead>
              <button
                type="button"
                class="toggle"
                data-testid="toggle-sessions"
                :aria-label="layout.hidden.left ? 'Show sessions' : 'Hide sessions'"
                title="Sessions (Alt+S)"
                @click="layout.toggle('left')"
              >
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 4h14v12H3zM8 4v12" /></svg>
              </button>
            </template>
            <template #trail>
              <button
                type="button"
                class="toggle"
                data-testid="toggle-jobs"
                :aria-label="layout.hidden.right ? 'Show jobs and specs' : 'Hide jobs and specs'"
                title="Jobs and specs (Alt+D)"
                @click="layout.toggle('right')"
              >
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 4h14v12H3zM12 4v12" /></svg>
              </button>
            </template>
          </Chat>
        </div>
        <StatusLine
          v-if="selectedSession"
          :desk="desk"
          :session="selectedSession"
          :messages-only="served !== null && selectedThread?.mode === 'messages'"
          :can-compact="host.canCompact"
          @compact="compactFromStatus"
          @palette="openPalette()"
        />
      </main>
      <Splitter
        v-show="!layout.hidden.right"
        :layout="layout"
        side="right"
        label="Resize the jobs panel"
      />
      <div
        v-show="!layout.hidden.right"
        class="panel column"
        :style="{ width: `${layout.widths.right}px` }"
        data-testid="panel-right"
      >
        <div class="agents">
          <JobsPanel
            ref="jobsView"
            :desk="desk"
            :chat="chat"
            :notice="notice"
            :session="selectedSession"
            :current="openedItem?.id"
            :viewing="modal.state.view?.type === 'thread' ? modal.state.view.agent : undefined"
            @open="(item) => open(item.id)"
            @agent="openAgent"
            @plan="openPlan"
            @graph="openJob"
          />
        </div>
        <SpecsPanel
          ref="specsView"
          :specs="specs"
          :layout="layout"
          :workspace="workspace"
          :away="!workspaces.active.value"
          :offline="state.connection !== 'open'"
          :can-launch="selectedSession?.can.message === true"
          :session="selectedSession?.id ?? null"
          :platform="desk.platform"
        />
      </div>
    </div>
    <SpecEntry :specs="specs" />
    <ContextMenu :platform="desk.platform" @error="fail" />
    <Modal
      ref="modalView"
      :desk="desk"
      :chat="chat"
      :modal="modal"
      @returned="returnFocus"
      @item="open"
    />
    <JobDoneDialog :desk="desk" @returned="returnFromJobDone" />
    <Settings :settings="settings" :pages="workspaces.opened.value" @returned="returnFocus" />
    <Palette
      :open="paletteOpen"
      :registry="registry"
      :goto="goto"
      :recents="paletteRecents"
      :current="state.selected?.session ?? null"
      :dormant-only="dormantOnly"
      :initial="paletteQuery"
      :find="findSessions"
      @close="paletteOpen = false"
      @open="openFound"
      @resume="resumeFound"
      @refused="notice.show"
      @unlaunched="unlaunched"
    />
  </div>
</template>

<style>
:root {
  color-scheme: dark;
  --bg: #131417;
  --bar: #0e0f11;
  --panel: #131417;
  --panel-2: #1b1d21;
  --panel-3: #1f2126;
  --border: #25272d;
  --border-strong: #3a3d45;
  --fg: #e9e9e6;
  --fg-strong: #ffffff;
  --fg-2: #c4c4bf;
  --muted: #a3a39d;
  --muted-2: #85857f;
  --focus: #7aa7e0;
  --accent: #f5a524;
  --danger: #f87171;
  --warning: #f5a524;
  --ok: #4ade80;
  --unread: #60a5fa;
  --selected: #25272d;
  --hover: #1f2126;
  --field: #1b1d21;
  --field-border: #2c2f36;
  --sans: 'Inter Variable', system-ui, sans-serif;
  --mono: 'JetBrains Mono Variable', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  --fs-xs: 13px;
  --fs-s: 13px;
  --fs: 14px;
  --fs-l: 15px;
  --fs-xl: 16px;
  --fs-title: 18px;
  --column: 780px;
  --column-pad: 28px;
  line-height: 1.5;
  font-family: var(--sans);
  font-size: var(--fs-xl);
  background: var(--bg);
  color: var(--fg);
}
html,
body,
#app {
  height: 100%;
  margin: 0;
}
button,
input,
textarea {
  font: inherit;
  color: inherit;
  background: var(--panel-3);
  border: 1px solid var(--border);
  border-radius: 4px;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
input,
textarea {
  background: var(--field);
}
input::placeholder,
textarea::placeholder {
  color: var(--muted-2);
}
button:focus-visible,
input:focus-visible,
textarea:focus-visible {
  outline: 1px solid var(--focus);
  outline-offset: 0;
}
::selection {
  background: rgb(245 158 11 / 0.3);
}
dialog {
  color: inherit;
  background: var(--panel-2);
  border: 1px solid var(--border-strong);
}
dialog::backdrop {
  background: rgb(0 0 0 / 0.55);
}
* {
  scrollbar-width: thin;
  scrollbar-color: var(--border-strong) transparent;
}
</style>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.error {
  margin: 0;
  padding: 0.3rem 1rem;
  color: var(--danger);
  font-size: var(--fs);
}
.warning {
  margin: 0;
  padding: 0.3rem 1rem;
  color: var(--warning);
  font-size: var(--fs);
}
.panels {
  flex: 1;
  display: flex;
  min-height: 0;
}
.panel {
  flex: 0 1 auto;
  min-width: 180px;
  max-width: max(180px, 28vw);
  overflow: hidden;
}
.column {
  display: flex;
  flex-direction: column;
}
.sessions {
  flex: 1 1 0;
  min-height: 0;
}
.agents {
  flex: 1 1 0;
  min-height: 160px;
  overflow: hidden;
}
.center {
  flex: 1;
  display: flex;
  flex-direction: column;
  /* With both panels at their narrowest, a window 640px wide still fits. */
  min-width: 280px;
}
.stage {
  flex: 1;
  min-height: 0;
}
.toggle {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: none;
  color: var(--muted);
}
.toggle:hover {
  background: var(--selected);
  color: var(--fg-strong);
}
.toggle svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
}
.dock {
  padding: 8px 14px;
  border-top: 1px solid var(--border);
}
.empty {
  margin: auto;
  color: var(--muted);
  font-size: var(--fs);
  text-align: center;
}
.empty ul {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  gap: 6px;
  justify-content: center;
}
.empty button {
  padding: 4px 10px;
  font-family: var(--mono);
}
</style>
