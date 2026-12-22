<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import CenterView from './center/CenterView.vue';
import { centerCard, closesCenter, createCenter, dockedReport } from './center/center.ts';
import { composerFocused, focusComposer, submitComposer } from './center/gestures.ts';
import ReportDock from './center/ReportDock.vue';
import { isCompacting, runnerOf, targetRuns } from './chat/activity.ts';
import Chat from './chat/Chat.vue';
import { createChat, threadKey } from './chat/store.ts';
import Config from './config/Config.vue';
import LaunchProposal from './launch/LaunchProposal.vue';
import { createLauncher } from './launch/store.ts';
import Editors from './editors/Editors.vue';
import { createEditors, editorsWorkspace } from './editors/store.ts';
import Palette from './palette/Palette.vue';
import { foundSession, foundSessions } from './palette/search.ts';
import { createLayout } from './layout/layout.ts';
import Splitter from './layout/Splitter.vue';
import { currentPlatform } from './platform/index.ts';
import { openGesture, openLaunchProposal, spawnAgent } from './desk/actions.ts';
import { launchActions } from './launch/commands.ts';
import { readyProposals } from './launch/launch.ts';
import { type AgentView, cardOf } from './desk/status.ts';
import Desk from './desk/Desk.vue';
import { createDesk } from './desk/store.ts';
import { createReferences } from './references/store.ts';
import TopBar from './shell/TopBar.vue';
import VersionGate from './shell/VersionGate.vue';
import {
  COMMANDS,
  type CommandHost,
  dispatch,
  isTyping,
  keysOf,
  listed,
  step,
} from './shell/commands.ts';
import { slashCommands } from './shell/slash.ts';
import { createReport } from './report/store.ts';
import { createView, showsWorkspaceTabs } from './shell/view.ts';
import Tree from './tree/Tree.vue';
import { treeOf } from './tree/tree.ts';
import { vimStore } from './ui/vim.ts';
import { createWorkspaces } from './workspaces/store.ts';
import WorkspaceTabs from './workspaces/WorkspaceTabs.vue';

const chat = createChat();
const launcher = createLauncher();
const references = createReferences();
const editors = createEditors();
const desk = createDesk(currentPlatform(), {
  attach: (client) => {
    chat.attach(client);
    launcher.attach(client);
    references.attach(client);
    editors.attach(client);
  },
});
const center = createCenter();
const layout = createLayout();
const state = desk.state;
const paletteOpen = ref(false);
const dormantOnly = ref(false);
const view = createView();
const workspaces = createWorkspaces(desk);
const workspace = computed(() => workspaces.active.value ?? editorsWorkspace(state));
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

function openPalette(dormant = false): void {
  dormantOnly.value = dormant;
  paletteOpen.value = true;
}

function revealFound(session: string, resume: boolean): void {
  workspaces.reveal({ session, agent: null });
  if (resume) desk.resumeSession(session).catch(fail);
}
const revealed = (target: { session: string; agent: string | null }) => workspaces.reveal(target);
const treeView = ref<InstanceType<typeof Tree> | null>(null);
const deskView = ref<InstanceType<typeof Desk> | null>(null);

const selectedSession = computed(() =>
  treeOf(state)
    .flatMap((item) => item.sessions)
    .find((item) => item.id === state.selected?.session),
);
const served = computed(() => (selectedSession.value?.served === true ? state.selected : null));
const selectedThread = computed(() =>
  state.selected ? chat.threads[threadKey(state.selected)] : undefined,
);
const pendingAgent = computed(
  () =>
    selectedSession.value?.view?.waiting.find(
      (item) => item.name === state.selected?.agent && cardOf(item),
    ) ?? selectedSession.value?.view?.waiting[0],
);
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
  get sessionsView() {
    return view.current === 'sessions';
  },
  get canLaunch() {
    return view.current === 'sessions' && served.value !== null;
  },
  get canMessage() {
    const can = selectedSession.value?.can;
    return view.current === 'sessions' && (can?.message === true || can?.takeOver === true);
  },
  get hasSession() {
    return state.selected !== null;
  },
  get canOpenPending() {
    return (
      served.value !== null &&
      (pendingAgent.value !== undefined ||
        readyProposals(selectedSession.value?.view ?? null).length > 0)
    );
  },
  get canModify() {
    return served.value !== null && (selectedSession.value?.view?.waiting.length ?? 0) > 0;
  },
  get canStream() {
    return served.value !== null && selectedThread.value !== undefined;
  },
  get running() {
    return served.value !== null && targetRuns(state, served.value.session, served.value.agent);
  },
  get canCompact() {
    return (
      served.value !== null &&
      runnerOf(state, served.value.session, served.value.agent)?.compact === true &&
      !isCompacting(state, served.value.session, served.value.agent) &&
      chat.threads[threadKey(served.value)]?.compactAsked !== true
    );
  },
  get canDropAgent() {
    return served.value?.agent != null;
  },
  get canResume() {
    return selectedSession.value?.can.resume === true;
  },
  get canArchive() {
    return selectedSession.value?.can.archive === true;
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
    center.close();
    void focusComposer();
  },
  get composing() {
    return composerFocused();
  },
  sendMessage: submitComposer,
  focusTree: () => treeView.value?.focus(),
  focusDesk: () => deskView.value?.focus(),
  selectMain() {
    if (state.selected) desk.select({ session: state.selected.session, agent: null });
  },
  moveAgent(delta) {
    const selected = state.selected;
    if (!selected) return;
    const names = [null, ...(selectedSession.value?.view?.agents.map((item) => item.name) ?? [])];
    const next = step(names, selected.agent, delta);
    if (next !== undefined) desk.select({ session: selected.session, agent: next });
  },
  moveSession(delta) {
    const list = sessionsOfWorkspace.value.map((item) => item.id);
    const next = step(list, state.selected?.session, delta);
    if (next !== undefined && next !== state.selected?.session) {
      desk.select({ session: next, agent: null });
    }
  },
  openPending() {
    const session = selectedSession.value;
    const agent = pendingAgent.value;
    const proposal = readyProposals(session?.view ?? null)[0];
    if (session && proposal) {
      void openLaunchProposal(desk, launcher, session.id, proposal);
      return;
    }
    if (!session || !agent) return;
    void openGesture(desk, center, session.id, agent, session.served, cardOf(agent) ?? 'report');
  },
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
    const card = action ? 'report' : (cardOf(agent) ?? 'report');
    await openGesture(desk, center, session, agent, true, card, action);
    return null;
  },
  async modify(args) {
    const [, name, text] = /^(\S+)\s+([\s\S]+)$/.exec(args) ?? [];
    if (!name || !text) return 'Say who and what: /modify <agent> <changes>.';
    const found = waitingAgent(name);
    if (typeof found === 'string') return found;
    try {
      center.finish(await createReport(desk).modify(found.session, found.agent.name, text));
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
  dropAgent() {
    const target = state.selected;
    if (!target?.agent) return;
    desk
      .closeAgent(target.session, target.agent)
      .then(() => desk.select({ session: target.session, agent: null }))
      .catch(fail);
  },
  resume() {
    if (state.selected) desk.resumeSession(state.selected.session).catch(fail);
  },
  archive() {
    if (state.selected) desk.archiveSession(state.selected.session).catch(fail);
  },
  createSession() {
    if (workspace.value) desk.createSession(workspace.value).catch(fail);
  },
  show: (next) => view.set(next),
};

const launchPalette = computed(() =>
  host.canLaunch && served.value
    ? launchActions(launcher.state.kinds, launcher.state.workflows).map((action) => ({
        id: action.id,
        label: action.label,
        run: () => void spawnAgent(desk, launcher, served.value!.session, { pick: action.pick }),
      }))
    : [],
);

function openProposal(id: number): void {
  const session = selectedSession.value;
  const proposal = session?.view?.proposals.find((item) => item.id === id);
  if (session && proposal) void openLaunchProposal(desk, launcher, session.id, proposal);
}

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
  const command = dispatch(COMMANDS, event, host, {
    typing: isTyping(event.target),
    modal: paletteOpen.value || document.querySelector('dialog[open]') !== null,
  });
  if (command) event.stopPropagation();
}

watch(
  () => [view.current, state.connection] as const,
  ([current, connection]) => {
    if (current === 'editors') {
      if (connection === 'open' && !editors.state.open) void editors.show(workspace.value);
    } else if (editors.state.open) editors.hide();
  },
  { immediate: true },
);
const docked = computed(() => dockedReport(center.state.view, state.selected));
const panel = computed(() => centerCard(center.state.view) !== null);

// A closed agent's line has nothing left to open.
function openLogged(name: string): void {
  const session = state.selected?.session;
  const found = treeOf(state)
    .flatMap((item) => item.sessions)
    .find((item) => item.id === session);
  const agent = found?.view?.agents.find((item) => item.name === name);
  if (session && agent) void openGesture(desk, center, session, agent, found!.served);
}

watch(
  () => [state.selected?.session, state.selected?.agent],
  () => {
    if (closesCenter(center.state.view, state.selected)) center.close();
  },
);
watch(
  () => center.state.view.type,
  (type, before) => {
    if (type === 'chat' && before !== 'chat') void focusComposer();
  },
);
watch(workspace, (name) => {
  if (editors.state.open && editors.state.workspace !== name) void editors.setWorkspace(name);
});
watch(
  () => editors.state.open,
  (open) => {
    if (!open && view.current === 'editors') view.set('sessions');
  },
);

onMounted(() => {
  window.addEventListener('keydown', onKey, true);
  void desk.start();
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKey, true);
  view.dispose();
  desk.stop();
});
</script>

<template>
  <div class="app">
    <TopBar :view="view.current" :connection="state.connection" @view="view.set">
      <template #tabs>
        <WorkspaceTabs v-if="showsWorkspaceTabs(view.current)" :workspaces="workspaces" />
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
      v-if="view.current === 'sessions' && !workspaces.active.value && workspaces.state.loaded"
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
    <div v-show="view.current === 'sessions' && workspaces.active.value" class="panels">
      <div class="panel" :style="{ width: `${layout.widths.left}px` }" data-testid="panel-left">
        <Tree
          ref="treeView"
          :desk="desk"
          :chat="chat"
          :workspace="workspaces.active.value ?? ''"
          @palette="openPalette"
        />
      </div>
      <Splitter :layout="layout" side="left" label="Resize the tree" />
      <main class="panel center" data-testid="panel-center">
        <CenterView v-if="panel" :desk="desk" :chat="chat" :launcher="launcher" :center="center" />
        <Chat
          v-show="!panel"
          :desk="desk"
          :chat="chat"
          :launcher="launcher"
          :references="references"
          :commands="slash"
          @palette="openPalette()"
          @agent="openLogged"
        >
          <template #dock>
            <ReportDock
              v-if="docked"
              :desk="desk"
              :chat="chat"
              :launcher="launcher"
              :center="center"
              :session="docked.session"
              :agent="docked.agent"
              :pick="docked.pick"
            />
          </template>
        </Chat>
      </main>
      <Splitter :layout="layout" side="right" label="Resize the Desk" />
      <div class="panel" :style="{ width: `${layout.widths.right}px` }" data-testid="panel-right">
        <div class="side">
          <Desk
            ref="deskView"
            :desk="desk"
            :workspace="workspaces.active.value ?? ''"
            :opened="workspaces.opened.value"
            :reveal="revealed"
            :center="center"
            @proposal="openProposal"
          />
        </div>
      </div>
    </div>
    <p
      v-if="view.current !== 'sessions' && state.connection !== 'open'"
      class="waiting"
      data-testid="view-waiting"
    >
      Waiting for the server…
    </p>
    <Editors
      v-if="view.current === 'editors' && editors.state.open"
      page
      :editors="editors"
      :desk="state"
    />
    <Config
      page
      :desk="desk"
      :open="view.current === 'config' && state.connection === 'open'"
      :workspace="workspace"
      @close="view.set('sessions')"
    />
    <Palette
      :open="paletteOpen"
      :actions="paletteActions"
      :dormant="dormantSessions"
      :dormant-only="dormantOnly"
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
  --bg: #0e0f11;
  --panel: #131417;
  --panel-2: #17181b;
  --panel-3: #1c1d21;
  --border: #2c2e34;
  --border-strong: #3a3c43;
  --fg: #e6e6e3;
  --fg-2: #c9c9c4;
  --muted: #9c9c96;
  --muted-2: #85857f;
  --accent: #f59e0b;
  --on-accent: #1a1204;
  --danger: #f87171;
  --warning: #f59e0b;
  --ok: #4ade80;
  --unread: #60a5fa;
  --hover: #1c1d21;
  --selected: #23242a;
  --field: #0e0f11;
  --sans: Inter, system-ui, sans-serif;
  --mono: 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  --fs-xs: 11px;
  --fs-s: 12px;
  --fs: 13px;
  --fs-l: 14px;
  --fs-xl: 16px;
  line-height: 1.45;
  font-family: var(--sans);
  font-size: var(--fs-l);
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
  outline: 1px solid var(--accent);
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
  flex: none;
  min-width: 0;
  overflow: hidden;
}
.side {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.side > :first-child {
  flex: 1;
  min-height: 0;
}
.center {
  flex: 1;
  min-width: 320px;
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
.waiting {
  margin: auto;
  color: var(--muted);
  font-size: var(--fs);
}
</style>
