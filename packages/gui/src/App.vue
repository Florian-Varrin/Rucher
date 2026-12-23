<script setup lang="ts">
import type { PendingItem } from '@rucher/protocol';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { composerFocused, focusComposer, submitComposer } from './chat/focus.ts';
import { hasFoldLines, isLineToggle, selectLine } from './chat/folds.ts';
import { isCompacting, runnerOf, targetRuns } from './chat/activity.ts';
import Chat from './chat/Chat.vue';
import { createChat, threadKey } from './chat/store.ts';
import LaunchProposal from './launch/LaunchProposal.vue';
import { createLauncher } from './launch/store.ts';
import Palette from './palette/Palette.vue';
import { foundSession, foundSessions } from './palette/search.ts';
import { createLayout, leaveSide } from './layout/layout.ts';
import Splitter from './layout/Splitter.vue';
import { currentPlatform } from './platform/index.ts';
import { openLaunchProposal, openMadeProposal, spawnAgent } from './desk/actions.ts';
import { createSeries } from './item/store.ts';
import { launchActions } from './launch/commands.ts';
import type { AgentView } from './desk/status.ts';
import JobsPanel from './desk/JobsPanel.vue';
import { createDesk } from './desk/store.ts';
import { createReferences } from './references/store.ts';
import StatusLine from './shell/StatusLine.vue';
import TopBar from './shell/TopBar.vue';
import VersionGate from './shell/VersionGate.vue';
import {
  COMMANDS,
  type CommandHost,
  dispatch,
  keepPage,
  isTyping,
  keysOf,
  listed,
  step,
} from './shell/commands.ts';
import { requestedProposals } from './launch/launch.ts';
import { slashCommands } from './shell/slash.ts';
import { createReport } from './report/store.ts';
import { typedOption } from './report/typed.ts';
import Modal from './modal/Modal.vue';
import { createModal } from './modal/store.ts';
import { createNotice } from './shell/notice.ts';
import Tree from './tree/Tree.vue';
import { treeOf } from './tree/tree.ts';
import { vimStore } from './ui/vim.ts';
import { createWorkspaces } from './workspaces/store.ts';
import WorkspaceTabs from './workspaces/WorkspaceTabs.vue';

const chat = createChat();
const launcher = createLauncher();
const references = createReferences();
const desk = createDesk(currentPlatform(), {
  attach: (client) => {
    chat.attach(client);
    launcher.attach(client);
    references.attach(client);
  },
});
const modal = createModal();
const notice = createNotice();
const series = createSeries({
  desk,
  chat,
  items: (session) =>
    treeOf(state)
      .flatMap((item) => item.sessions)
      .find((item) => item.id === session)?.pending ?? [],
});
const layout = createLayout();
const state = desk.state;
const paletteOpen = ref(false);
const dormantOnly = ref(false);
const paletteQuery = ref('');
const workspaces = createWorkspaces(desk);
const workspace = computed(() => {
  if (workspaces.active.value) return workspaces.active.value;
  const views = state.snapshot?.workspaces;
  const selected = views?.find((view) =>
    view.sessions.some((item) => item.id === state.selected?.session),
  );
  return (selected ?? views?.[0])?.workspace ?? null;
});
const sessionActions = computed(() =>
  treeOf(state)
    .filter((item) => workspaces.opened.value.includes(item.name))
    .flatMap((item) =>
      item.sessions
        .filter((session) => session.age === 'recent' || session.age === 'past')
        .map((session) => ({
          id: `session-${session.id}`,
          label: `${item.name} / ${session.name}`,
          run: () => workspaces.reveal({ session: session.id, agent: null }),
        })),
    ),
);
const dormantSessions = computed(() =>
  state.sessions
    .filter((session) => session.age === 'dormant' && session.workspace === workspace.value)
    .map((session) => foundSession(session)),
);

async function findSessions(question: string, all: boolean) {
  const result = await desk.find({
    question,
    ...(all || !workspace.value ? { all: true } : { workspace: workspace.value }),
  });
  return foundSessions(result);
}

function openPalette(dormant = false, query = ''): void {
  dormantOnly.value = dormant;
  paletteQuery.value = query;
  paletteOpen.value = true;
}

function revealFound(session: string, resume: boolean): void {
  workspaces.reveal({ session, agent: null });
  if (resume) desk.resumeSession(session).catch(fail);
}
const chatView = ref<InstanceType<typeof Chat> | null>(null);
const treeView = ref<InstanceType<typeof Tree> | null>(null);
const jobsView = ref<InstanceType<typeof JobsPanel> | null>(null);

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
  (saved) => saved && series.saved(saved.session, saved.agent, saved.version),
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

// The agent a typed name means, `@` or not, or why it cannot be acted on.
function waitingAgent(typed: string): { session: string; agent: AgentView } | string {
  const name = typed.replace(/^@/, '');
  const session = selectedSession.value;
  const agent = session?.view?.waiting.find((item) => item.name === name);
  return session && agent ? { session: session.id, agent } : `${name} does not wait on you.`;
}

const host: CommandHost = {
  get canLaunch() {
    return served.value !== null;
  },
  get canMessage() {
    const can = selectedSession.value?.can;
    return can?.message === true || can?.takeOver === true;
  },
  get canOpenPending() {
    return openedItem.value !== undefined || (selectedSession.value?.pending.length ?? 0) > 0;
  },
  get canOpenDetail() {
    return readable.value !== undefined;
  },
  get modalOpen() {
    return modal.state.view !== null || chatView.value?.referencesOpen === true;
  },
  get canReference() {
    return selectedSession.value !== undefined;
  },
  async references(path) {
    if (!path) {
      chatView.value?.openReferences();
      return null;
    }
    await references.add([path]);
    const { error } = references.state;
    if (!error) notice.show(`${path.split(/[\\/]/).pop()} attached`);
    return error;
  },
  get canPickImages() {
    return chatView.value?.canPickImages === true;
  },
  pickImages: () => void chatView.value?.pickImages(),
  get canTakeOver() {
    return selectedSession.value?.can.takeOver === true && state.connection === 'open';
  },
  takeOver: () => void chatView.value?.attach(),
  get canSelectLine() {
    return !paletteOpen.value && hasFoldLines();
  },
  get canModify() {
    return served.value !== null && (selectedSession.value?.view?.waiting.length ?? 0) > 0;
  },
  get canStream() {
    return served.value !== null && selectedThread.value !== undefined;
  },
  get running() {
    return served.value !== null && targetRuns(state, served.value.session, null);
  },
  get canCompact() {
    return (
      served.value !== null &&
      runnerOf(state, served.value.session, null)?.compact === true &&
      !isCompacting(state, served.value.session, null) &&
      chat.threads[threadKey(served.value)]?.compactAsked !== true
    );
  },
  get canResume() {
    return selectedSession.value?.can.resume === true;
  },
  get canArchive() {
    return selectedSession.value?.can.archive === true;
  },
  get canCloseSession() {
    return selectedSession.value?.can.close === true;
  },
  get canCreateSession() {
    return Boolean(workspace.value) && state.connection === 'open';
  },
  togglePalette() {
    if (paletteOpen.value) paletteOpen.value = false;
    else openPalette();
  },
  cycleWorkspace: (delta) => workspaces.cycle(delta),
  launch() {
    if (served.value) void spawnAgent(desk, launcher, served.value.session, {});
  },
  focusComposer() {
    series.leave();
    void focusComposer();
  },
  get composing() {
    return composerFocused();
  },
  sendMessage: submitComposer,
  focusTree() {
    layout.hidden.left = false;
    void nextTick(() => treeView.value?.focus());
  },
  focusDesk() {
    layout.hidden.right = false;
    void nextTick(() => jobsView.value?.focus());
  },
  toggleSessions: () => layout.toggle('left'),
  toggleJobs: () => layout.toggle('right'),
  closeSession() {
    if (state.selected) desk.closeSession(state.selected.session).catch(fail);
  },
  moveSession(delta) {
    const list = sessionsOfWorkspace.value.map((item) => item.id);
    const next = step(list, state.selected?.session, delta);
    if (next !== undefined && next !== state.selected?.session) {
      desk.select({ session: next, agent: null });
    }
  },
  openPending() {
    if (!selectedSession.value) return;
    if (openedItem.value !== undefined) series.skip();
    else open();
  },
  openDetail() {
    if (readable.value) modal.open(readable.value);
  },
  selectLine,
  async next(args) {
    const [name, action, ...rest] = args.split(/\s+/).filter(Boolean);
    if (!name) {
      host.openPending();
      return null;
    }
    if (rest.length > 0) return 'One action at a time: /next [agent] [action].';
    const found = waitingAgent(name);
    if (typeof found === 'string') return found;
    const { session, agent } = found;
    const item = selectedSession.value?.pending.find((one) => one.agent === agent.name);
    if (!action) {
      if (!item) return `${agent.name} has nothing to answer.`;
      open(item.id);
      return null;
    }
    try {
      return await carry(session, agent.name, action, item?.id);
    } catch (error) {
      return (error as Error).message;
    }
  },
  async modify(args) {
    const [, name, text] = /^(\S+)\s+([\s\S]+)$/.exec(args) ?? [];
    if (!name || !text) return 'Say who and what: /modify <agent> <changes>.';
    const found = waitingAgent(name);
    if (typeof found === 'string') return found;
    try {
      notice.show(await createReport(desk).modify(found.session, found.agent.name, text));
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  },
  toggleStream() {
    const target = state.selected;
    const thread = selectedThread.value;
    if (target && thread) chat.setMode(target, thread.mode === 'full' ? 'messages' : 'full');
  },
  toggleVim: () => vimStore.toggle(),
  stop() {
    if (state.selected) void chat.interrupt(state.selected);
  },
  compact(focus) {
    if (state.selected) void chat.compact(state.selected, focus, host.running);
  },
  resume() {
    if (state.selected) desk.resumeSession(state.selected.session).catch(fail);
  },
  archive() {
    if (state.selected) desk.archiveSession(state.selected.session).catch(fail);
  },
  createSession() {
    layout.hidden.left = false;
    void nextTick(() => treeView.value?.openNew());
  },
};

// Opens a waiting item of the session in view, the first one without an id.
function open(item?: string): void {
  const session = selectedSession.value?.id;
  if (!session) return;
  series.open(session, item);
  void nextTick(() => chatView.value?.focusItem());
}

// An action typed after an agent's name. One that asks something first opens the item instead.
async function carry(
  session: string,
  agent: string,
  typed: string,
  item: string | undefined,
): Promise<string | null> {
  const report = createReport(desk);
  const options = (await report.load(session, agent))?.options ?? [];
  const option = typedOption(options, typed);
  if (!option) return `${typed} is not offered now.`;
  const asks = option.type === 'promote' || (option.type === 'send-back' && !option.round);
  if (!asks) {
    const result = await report.next(session, agent, option);
    if (result.proposal) {
      await openMadeProposal(desk, launcher, session, result.proposal);
      return null;
    }
    if (!['questions', 'triage', 'promote'].includes(result.open ?? '')) {
      notice.show(result.done);
      return null;
    }
  }
  if (!item) return `${agent} has nothing to answer.`;
  open(item);
  return null;
}

function editProposal(item: PendingItem): void {
  const session = selectedSession.value;
  const proposal = session?.view?.proposals.find((one) => `proposal:${one.id}` === item.id);
  if (!session || !proposal) return;
  series.leave();
  void openLaunchProposal(desk, launcher, session.id, proposal);
}

watch(
  () => JSON.stringify(selectedSession.value?.pending),
  () => {
    if (series.state.session === selectedSession.value?.id) series.sync();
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

// A command that moves the focus keeps it: it may take some ticks to do so.
watch(paletteOpen, (open) => {
  if (open) return;
  setTimeout(() => {
    if (document.activeElement === document.body) returnFocus();
  });
});

const dismissals = computed(() =>
  requestedProposals(selectedSession.value?.view ?? null).map((proposal) => ({
    id: `dismiss-request-${proposal.id}`,
    label: `Dismiss launch request ${proposal.id}`,
    confirm: `Confirm: dismiss launch request ${proposal.id}`,
    run: () => void desk.dismissProposal(state.selected!.session, proposal.id).catch(fail),
  })),
);

watch(
  () => selectedSession.value?.name,
  (name) => desk.platform.setTitle?.(name ?? 'Rucher'),
);

const launchPalette = computed(() =>
  host.canLaunch && served.value
    ? launchActions(launcher.state.kinds, launcher.state.workflows).map((action) => ({
        id: action.id,
        label: action.label,
        run: () => void spawnAgent(desk, launcher, served.value!.session, { pick: action.pick }),
      }))
    : [],
);

watch(
  () => [state.connection, workspace.value] as const,
  ([connection, name]) => {
    if (connection === 'open') void launcher.load(name || null);
  },
  { immediate: true },
);

const paletteActions = computed(() => [
  ...sessionActions.value,
  ...launchPalette.value,
  ...dismissals.value,
  ...listed(COMMANDS, host).map((command) => ({
    id: command.id,
    label: command.label,
    keys: keysOf(command),
    confirm: command.confirm,
    run: () => command.run(host),
  })),
]);

const slash = computed(() => slashCommands(COMMANDS, host));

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

// What a notification or the launch asked for: its session, then what waits there.
watch(
  () => [state.opening, state.snapshot, state.connection] as const,
  ([wanted]) => {
    if (!wanted || state.connection !== 'open') return;
    const session = treeOf(state)
      .flatMap((item) => item.sessions)
      .find((item) => item.id === wanted.session);
    if (!session) return;
    state.opening = null;
    modal.close();
    workspaces.reveal({ session: session.id, agent: null });
    const item = session.pending.find((one) => one.agent === wanted.agent);
    if (item) void nextTick(() => open(item.id));
  },
);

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
    <TopBar :connection="state.connection">
      <template #tabs>
        <WorkspaceTabs :workspaces="workspaces" />
      </template>
      <template #actions>
        <LaunchProposal :desk="desk" :chat="chat" :launcher="launcher" />
      </template>
    </TopBar>
    <VersionGate :desk="desk" />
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
        class="panel"
        :style="{ width: `${layout.widths.left}px` }"
        data-testid="panel-left"
      >
        <Tree
          ref="treeView"
          :desk="desk"
          :chat="chat"
          :workspace="workspaces.active.value ?? ''"
          @palette="openPalette"
        />
      </div>
      <Splitter v-show="!layout.hidden.left" :layout="layout" side="left" label="Resize the tree" />
      <main class="center" data-testid="panel-center">
        <div class="stage">
          <Chat
            ref="chatView"
            :series="series"
            :unsaved="unsaved?.agent"
            :unsaved-item="unsavedItem"
            @edit="editProposal"
            @detail="host.openDetail"
            @plan="host.openDetail"
            @pending="open()"
            :desk="desk"
            :chat="chat"
            :launcher="launcher"
            :references="references"
            :commands="slash"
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
                :aria-label="layout.hidden.right ? 'Show jobs' : 'Hide jobs'"
                title="Jobs (Alt+D)"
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
        class="panel"
        :style="{ width: `${layout.widths.right}px` }"
        data-testid="panel-right"
      >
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
        />
      </div>
    </div>
    <Modal :desk="desk" :chat="chat" :modal="modal" @returned="returnFocus" />
    <Palette
      :open="paletteOpen"
      :actions="paletteActions"
      :dormant="dormantSessions"
      :dormant-only="dormantOnly"
      :initial="paletteQuery"
      :find="findSessions"
      @close="paletteOpen = false"
      @open="(session) => revealFound(session, false)"
      @resume="(session) => revealFound(session, true)"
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
select,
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
select,
textarea {
  background: var(--field);
}
input::placeholder,
textarea::placeholder {
  color: var(--muted-2);
}
button:focus-visible,
input:focus-visible,
select:focus-visible,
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
.center {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 320px;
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
