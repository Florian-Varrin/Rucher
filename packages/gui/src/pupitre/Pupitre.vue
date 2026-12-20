<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import { type Center, type CenterView, createCenter } from '../center/center.ts';
import type { Chat } from '../chat/store.ts';
import type { Launcher } from '../launch/store.ts';
import { treeOf } from '../tree/tree.ts';
import { agentWorks, contextOf } from '../chat/activity.ts';
import AgentRow from './AgentRow.vue';
import { contextGauge } from './context.ts';
import PermissionCard from './PermissionCard.vue';
import { createReorder, revealTarget, spawnAgent } from './actions.ts';
import {
  type AgentView,
  mainLine,
  rowGesture,
  runTag,
  sessionIcons,
  strayPermissions,
} from './status.ts';
import type { Pupitre, Target } from './store.ts';

const props = defineProps<{
  pupitre: Pupitre;
  chat: Chat;
  launcher: Launcher;
  // The workspace in view; without it, the selected session's.
  workspace?: string | null | undefined;
  // The workspaces open in tabs; without it, every workspace.
  opened?: readonly string[] | undefined;
  reveal?: ((target: Target) => void) | undefined;
  center?: Center | undefined;
}>();
const state = props.pupitre.state;
const center = props.center ?? createCenter();
const loaded = ref<MethodResult<'agent.context'> | null>(null);

const workspaces = computed(() => treeOf(state));
const sessions = computed(() => workspaces.value.flatMap((workspace) => workspace.sessions));
const selectedWorkspace = computed(
  () =>
    workspaces.value.find((workspace) =>
      workspace.sessions.some((session) => session.id === state.selected?.session),
    )?.name,
);
const active = computed(() => props.workspace ?? selectedWorkspace.value ?? null);
const current = computed(() => {
  const session = sessions.value.find((item) => item.id === state.selected?.session);
  const owner = workspaces.value.find((workspace) => workspace.sessions.includes(session!));
  return session && (active.value === null || owner?.name === active.value) ? session : undefined;
});
const view = computed(() => current.value?.view ?? null);
const main = computed(() => mainLine(view.value ?? { main: null, turn: null }));
const runners = computed(() => state.snapshot?.runners ?? []);
const summary = computed(() => state.sessions.find((item) => item.id === current.value?.id));
const mainRun = computed(() =>
  runTag({
    harness: view.value?.harness ?? summary.value?.harness,
    model: view.value?.model ?? summary.value?.model,
    effort: view.value?.effort ?? summary.value?.effort,
  }),
);
const workflows = reactive<Record<string, string>>({});
const list = ref<HTMLElement | null>(null);
let workflowAsk = 0;

const ELSEWHERE_KEY = 'rucher.gui.elsewhere';
const elsewhereOpen = ref(globalThis.localStorage?.getItem(ELSEWHERE_KEY) !== 'folded');
function toggleElsewhere(): void {
  elsewhereOpen.value = !elsewhereOpen.value;
  globalThis.localStorage?.setItem(ELSEWHERE_KEY, elsewhereOpen.value ? 'open' : 'folded');
}

function runnerOfAgent(agent: string) {
  return runners.value.find(
    (runner) => runner.session === current.value?.id && (runner.agent ?? null) === agent,
  );
}

watch(
  () => [state.selected?.session, state.selected?.agent] as const,
  async ([session, agent]) => {
    loaded.value = null;
    if (!session || !agent) return;
    try {
      loaded.value = await props.pupitre.request('agent.context', { session, agent });
    } catch {
      loaded.value = null;
    }
  },
);

watch(
  () =>
    [
      current.value?.id ?? '',
      view.value?.agents.map((agent) => `${agent.name}:${agent.status}`).join(',') ?? '',
    ] as const,
  async ([session]) => {
    const ask = ++workflowAsk;
    if (!session) {
      for (const key of Object.keys(workflows)) delete workflows[key];
      return;
    }
    const agents = view.value?.agents ?? [];
    const entries = await Promise.all(
      agents.map(async (agent) => {
        try {
          const { summary: report } = await props.pupitre.request('agent.report', {
            session,
            agent: agent.name,
          });
          const step = report?.step;
          return [
            agent.name,
            step ? `${step.run.name} ${step.index + 1}/${step.run.steps.length}` : '',
          ] as const;
        } catch {
          return [agent.name, ''] as const;
        }
      }),
    );
    if (ask !== workflowAsk || current.value?.id !== session) return;
    for (const key of Object.keys(workflows)) delete workflows[key];
    for (const [name, label] of entries) workflows[name] = label;
  },
);

watch(
  () => [current.value?.id, (view.value?.waiting.length ?? 0) > 1] as const,
  ([, reorderable]) => {
    if (!reorderable) reorder.active.value = false;
  },
);
watch(
  () => current.value?.id,
  () => (reorder.active.value = false),
);

const reorder = createReorder(props.pupitre, () =>
  current.value
    ? { session: current.value.id, waiting: view.value?.waiting.map((item) => item.name) ?? [] }
    : null,
);
const reordering = reorder.active;

async function pin(agent: string, delta: number): Promise<void> {
  if (!(await reorder.move(agent, delta))) return;
  await nextTick();
  list.value?.querySelector<HTMLElement>(`[data-testid="agent-${agent}"] .agent`)?.focus();
}

function reorderKey(event: KeyboardEvent, agent: string): void {
  if (!reorder.active.value) return;
  if (reorder.key(event.key, agent)) {
    event.preventDefault();
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      void nextTick().then(() =>
        list.value?.querySelector<HTMLElement>(`[data-testid="agent-${agent}"] .agent`)?.focus(),
      );
    }
  }
}

function permissionsOfSession(session: string) {
  return runners.value
    .filter((runner) => runner.session === session)
    .flatMap((runner) =>
      runner.permissions.map((permission) => ({ permission, who: runner.agent ?? 'main' })),
    );
}

// A waiting session of another open workspace is only a pointer: revealing it opens its tab.
const elsewhere = computed(() =>
  workspaces.value
    .filter(
      (workspace) =>
        !props.opened || workspace.name === active.value || props.opened.includes(workspace.name),
    )
    .flatMap((workspace) =>
      workspace.sessions
        .filter((session) => session.id !== current.value?.id)
        .map((session) => {
          const permissions = permissionsOfSession(session.id);
          return {
            session,
            local: workspace.name === active.value,
            label:
              workspace.name === active.value
                ? session.name
                : `${workspace.name} / ${session.name}`,
            icons: sessionIcons(session.view, permissions.length),
            permissions,
          };
        })
        .filter(
          (item) =>
            item.local ||
            item.permissions.length > 0 ||
            (item.session.view?.waiting.length ?? 0) > 0,
        ),
    ),
);

function gaugeOf(agent: string) {
  const session = current.value?.id;
  const gauge = session ? contextOf(state, session, agent) : undefined;
  return gauge && contextGauge(gauge, !agentWorks(state, session!, agent));
}

function permissionsOf(agent: string | null) {
  return runners.value
    .filter((runner) => runner.session === current.value?.id && (runner.agent ?? null) === agent)
    .flatMap((runner) => runner.permissions);
}

// The permissions of agents no list shows (closed, or not in Carnet yet): the Waiting section is the
// only place left to resolve them.
const strays = computed(() =>
  strayPermissions(
    runners.value,
    current.value?.id,
    [
      ...(view.value?.waiting ?? []),
      ...(view.value?.blocked ?? []),
      ...(view.value?.running ?? []),
    ].map((agent) => agent.name),
  ),
);

const mainPermissions = computed(() => permissionsOf(null));
const waitingCount = computed(
  () => mainPermissions.value.length + strays.value.length + (view.value?.waiting.length ?? 0),
);
const canLaunch = computed(() => current.value?.served === true && state.connection === 'open');

function open(agent: AgentView): void {
  if (current.value) props.pupitre.select({ session: current.value.id, agent: agent.name });
}

// After the selection settles: a new selection closes the questions and triage cards.
async function openWaiting(agent: AgentView): Promise<void> {
  const gesture = rowGesture(agent, current.value?.served === true);
  open(agent);
  if (!gesture) return;
  await nextTick();
  openCard(gesture, agent.name);
}

function openCard(type: 'questions' | 'triage' | 'report', agent: string | null): void {
  if (!current.value) return;
  const session = current.value.id;
  if (type === 'report') {
    // The report is read beside its agent's chat.
    const target = agent ?? view.value?.waiting[0]?.name ?? null;
    if (target) props.pupitre.select({ session, agent: target });
    center.open({ type, session, agent: target });
    return;
  }
  center.open({ type, session, agent } as CenterView);
}

async function newAgent(): Promise<void> {
  center.close();
  await spawnAgent(props.pupitre, props.launcher, current.value!.id, {});
}
</script>

<template>
  <aside class="pupitre" data-testid="pupitre" aria-labelledby="pupitre-title">
    <header>
      <h2 id="pupitre-title">Pupitre</h2>
      <span class="session" data-testid="pupitre-session">{{ current?.title ?? '' }}</span>
    </header>

    <p v-if="center.state.notice" class="notice" role="status" data-testid="pupitre-notice">
      {{ center.state.notice }}
    </p>

    <template v-if="current">
      <section aria-labelledby="main-title">
        <h3 id="main-title"><span>Main</span></h3>
        <p class="main" data-testid="main-line">
          <span aria-hidden="true">{{ main.emoji }}</span> {{ main.text }}
        </p>
        <p v-if="mainRun" class="muted" data-testid="session-run">{{ mainRun }}</p>
        <section
          v-if="state.selected?.agent"
          class="agent-context"
          data-testid="agent-context"
          aria-label="Agent context"
        >
          <p class="muted">
            {{ state.selected.agent }}
            · {{ view?.agents.find((item) => item.name === state.selected?.agent)?.kind }} ·
            {{ view?.agents.find((item) => item.name === state.selected?.agent)?.status }}
            <template v-if="view?.agents.find((item) => item.name === state.selected?.agent)?.note">
              · {{ view?.agents.find((item) => item.name === state.selected?.agent)?.note }}
            </template>
          </p>
          <p v-if="loaded?.mission" data-testid="agent-mission">{{ loaded.mission }}</p>
          <p v-else-if="loaded?.task" class="muted">{{ loaded.task }}</p>
          <ul v-if="loaded?.attachments.length" data-testid="agent-attachments">
            <li v-for="(part, index) in loaded.attachments" :key="index">
              {{ part.title }}{{ part.bytes != null ? ` · ${part.bytes} B` : ''
              }}{{ part.missing ? ' · missing' : '' }}
            </li>
          </ul>
        </section>
      </section>

      <section aria-labelledby="waiting-title">
        <h3 id="waiting-title">
          <span data-testid="waiting-title">Waiting · {{ waitingCount }}</span>
          <span class="tools">
            <button
              v-if="current.served && (view?.waiting.length ?? 0) > 1"
              type="button"
              class="tool"
              data-testid="reorder"
              :aria-pressed="reordering"
              @click="reorder.toggle()"
            >
              ⇅ reorder
            </button>
            <button
              v-if="current.served && view?.waiting.length"
              type="button"
              class="tool"
              data-testid="next-first"
              aria-label="Next action of the first agent waiting"
              @click="openCard('report', null)"
            >
              next
            </button>
            <button
              type="button"
              class="tool"
              data-testid="new-agent"
              :disabled="!canLaunch"
              @click="newAgent"
            >
              + agent
            </button>
          </span>
        </h3>
        <PermissionCard
          v-for="permission in mainPermissions"
          :key="permission.id"
          :pupitre="pupitre"
          :permission="permission"
          who="main"
        />
        <PermissionCard
          v-for="item in strays"
          :key="item.permission.id"
          :pupitre="pupitre"
          :permission="item.permission"
          :who="item.who"
        />
        <p v-if="waitingCount === 0" class="muted">nothing</p>
        <p v-if="reordering" class="muted hint" role="status">
          ↑ ↓ move the focused agent · Enter or Esc done
        </p>
        <ol v-if="view?.waiting.length" ref="list" data-testid="waiting" :class="{ reordering }">
          <AgentRow
            v-for="agent in view.waiting"
            :key="agent.id"
            :pupitre="pupitre"
            :agent="agent"
            :permissions="permissionsOf(agent.name)"
            :context="gaugeOf(agent.name)"
            :served="current.served"
            :reordering="reordering"
            :harness="agent.harness ?? runnerOfAgent(agent.name)?.harness ?? undefined"
            :model="agent.model"
            :effort="agent.effort"
            :workflow="workflows[agent.name] || undefined"
            @open="openWaiting(agent)"
            @answer="openCard('questions', agent.name)"
            @triage="openCard('triage', agent.name)"
            @next="openCard('report', agent.name)"
            @move="(delta) => pin(agent.name, delta)"
            @keydown="(event: KeyboardEvent) => reorderKey(event, agent.name)"
          />
        </ol>
      </section>

      <section v-if="view?.blocked.length" aria-labelledby="blocked-title">
        <h3 id="blocked-title">
          <span data-testid="blocked-title">Waiting on agents · {{ view.blocked.length }}</span>
        </h3>
        <ol data-testid="blocked">
          <AgentRow
            v-for="agent in view.blocked"
            :key="agent.id"
            :pupitre="pupitre"
            :agent="agent"
            :permissions="permissionsOf(agent.name)"
            :context="gaugeOf(agent.name)"
            :served="current.served"
            :harness="agent.harness ?? runnerOfAgent(agent.name)?.harness ?? undefined"
            :model="agent.model"
            :effort="agent.effort"
            :workflow="workflows[agent.name] || undefined"
            @open="open(agent)"
            @answer="openCard('questions', agent.name)"
            @triage="openCard('triage', agent.name)"
            @next="openCard('report', agent.name)"
          />
        </ol>
      </section>

      <section v-if="view?.running.length" aria-labelledby="running-title">
        <h3 id="running-title">
          <span data-testid="running-title">Running · {{ view.running.length }}</span>
        </h3>
        <ol data-testid="running">
          <AgentRow
            v-for="agent in view.running"
            :key="agent.id"
            :pupitre="pupitre"
            :agent="agent"
            :permissions="permissionsOf(agent.name)"
            :context="gaugeOf(agent.name)"
            :served="current.served"
            :harness="agent.harness ?? runnerOfAgent(agent.name)?.harness ?? undefined"
            :model="agent.model"
            :effort="agent.effort"
            :workflow="workflows[agent.name] || undefined"
            @open="open(agent)"
            @answer="openCard('questions', agent.name)"
            @triage="openCard('triage', agent.name)"
            @next="openCard('report', agent.name)"
          />
        </ol>
      </section>
    </template>

    <section aria-labelledby="elsewhere-title">
      <h3 id="elsewhere-title">
        <button
          type="button"
          class="fold"
          data-testid="elsewhere-fold"
          :aria-expanded="elsewhereOpen"
          aria-controls="elsewhere-list"
          @click="toggleElsewhere"
        >
          <span data-testid="elsewhere-title">Elsewhere · {{ elsewhere.length }}</span>
          <span aria-hidden="true">{{ elsewhereOpen ? '▾' : '▸' }}</span>
        </button>
      </h3>
      <template v-if="elsewhereOpen">
        <p v-if="elsewhere.length === 0" class="muted">nothing</p>
        <ul v-else id="elsewhere-list" data-testid="elsewhere">
          <li v-for="item in elsewhere" :key="item.session.id">
            <button
              type="button"
              class="there"
              :data-testid="`elsewhere-${item.session.name}`"
              :aria-label="`Show ${item.label}`"
              @click="revealTarget(props.pupitre, props.reveal, item.session.id)"
            >
              <span class="name">{{ item.label }}</span>
              <span class="icons" aria-hidden="true">{{ item.icons }}</span>
            </button>
            <template v-if="item.local">
              <PermissionCard
                v-for="entry in item.permissions"
                :key="entry.permission.id"
                :pupitre="pupitre"
                :permission="entry.permission"
                :who="`${item.label} › ${entry.who}`"
              />
            </template>
          </li>
        </ul>
      </template>
    </section>
  </aside>
</template>

<style scoped>
.pupitre {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow-y: auto;
  padding: 0 12px 12px;
  font-size: var(--fs);
}
header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-size: var(--fs-l);
  font-weight: 600;
}
h3 {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  margin: 14px 0 6px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted-2);
}
.tools {
  display: flex;
  gap: 4px;
}
.fold {
  all: unset;
  display: flex;
  justify-content: space-between;
  width: 100%;
  cursor: pointer;
}
.fold:hover {
  color: var(--fg-2);
}
.fold:focus-visible {
  outline: 2px solid var(--accent);
}
.tool {
  font: inherit;
  font-family: var(--sans);
  font-size: var(--fs-s);
  letter-spacing: normal;
  text-transform: none;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--fg-2);
  border-radius: 4px;
  padding: 1px 6px;
  cursor: pointer;
}
.tool:hover:not(:disabled),
.tool[aria-pressed='true'] {
  border-color: var(--accent);
  color: var(--fg);
}
.tool:disabled {
  opacity: 0.4;
  cursor: default;
}
.tool:focus-visible,
.there:focus-visible {
  outline: 2px solid var(--accent);
}
ul,
ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
.muted,
.session {
  color: var(--muted);
}
.hint {
  margin: 0 0 4px;
  font-size: var(--fs-s);
}
.main {
  margin: 0;
}
.notice {
  margin: 8px 0 0;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.there {
  all: unset;
  box-sizing: border-box;
  display: flex;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 3px 4px;
  border-radius: 4px;
  cursor: pointer;
}
.there:hover {
  background: var(--hover);
}
.name {
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.icons {
  flex: none;
  color: var(--muted);
}
</style>
