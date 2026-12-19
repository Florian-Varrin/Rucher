<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import type { Chat } from '../chat/store.ts';
import type { Launcher, LaunchPreset } from '../launch/store.ts';
import QuestionsCard from '../questions/QuestionsCard.vue';
import ReportCard from '../report/ReportCard.vue';
import { treeOf } from '../tree/tree.ts';
import TriageCard from '../triage/TriageCard.vue';
import { agentWorks, contextOf } from '../chat/activity.ts';
import AgentRow from './AgentRow.vue';
import { contextGauge } from './context.ts';
import PermissionCard from './PermissionCard.vue';
import { type AgentView, LEGEND, mainLine, runTag } from './status.ts';
import type { Pupitre } from './store.ts';

const props = defineProps<{ pupitre: Pupitre; chat: Chat; launcher: Launcher }>();
const state = props.pupitre.state;
const loaded = ref<MethodResult<'agent.context'> | null>(null);

const workspaces = computed(() => treeOf(state));
const sessions = computed(() => workspaces.value.flatMap((workspace) => workspace.sessions));
const titles = computed(
  () => new Map(sessions.value.map((session) => [session.id, session.title])),
);
const current = computed(() =>
  sessions.value.find((session) => session.id === state.selected?.session),
);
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
  () => view.value?.agents.map((agent) => agent.name).join(',') ?? '',
  async () => {
    const session = current.value?.id;
    if (!session) return;
    for (const agent of view.value?.agents ?? []) {
      try {
        const { summary: report } = await props.pupitre.request('agent.report', {
          session,
          agent: agent.name,
        });
        const step = report?.step;
        workflows[agent.name] = step
          ? `${step.run.name} ${step.index + 1}/${step.run.steps.length}`
          : '';
      } catch {
        workflows[agent.name] = '';
      }
    }
  },
);

async function pin(agent: string, delta: number): Promise<void> {
  const session = current.value?.id;
  const waiting = view.value?.waiting.map((item) => item.name) ?? [];
  const at = waiting.indexOf(agent);
  const next = at + delta;
  if (!session || at < 0 || next < 0 || next >= waiting.length) return;
  const order = [...waiting];
  const [moved] = order.splice(at, 1);
  order.splice(next, 0, moved!);
  await props.pupitre.pinWaiting(session, order);
}

// The selected session's are resolved in place, on its main or agent; the other sessions' wait
// here, since a pending permission holds its runner whichever session is on screen.
const elsewhere = computed(() =>
  runners.value
    .filter((runner) => runner.session !== current.value?.id)
    .flatMap((runner) =>
      runner.permissions.map((permission) => ({
        permission,
        who: [titles.value.get(runner.session) ?? runner.session, runner.agent ?? 'main'].join(
          ' › ',
        ),
      })),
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

// A permission of an agent the status view does not list (closed, or not in Carnet yet).
const strays = computed(() => {
  const listed = new Set((view.value?.agents ?? []).map((agent) => agent.name));
  return runners.value
    .filter(
      (runner) =>
        runner.session === current.value?.id && runner.agent != null && !listed.has(runner.agent),
    )
    .flatMap((runner) =>
      runner.permissions.map((permission) => ({ permission, who: runner.agent! })),
    );
});

type Card =
  | { type: 'questions' | 'triage'; session: string; agent: string }
  // agent null: the first one waiting.
  | { type: 'report'; session: string; agent: string | null };
const card = ref<Card | null>(null);
const notice = ref<string | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
const NOTICE_MS = 6000;

function finished(line: string): void {
  card.value = null;
  notice.value = line;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = null), NOTICE_MS);
}

function open(agent: AgentView): void {
  if (current.value) props.pupitre.select({ session: current.value.id, agent: agent.name });
}

function openCard(type: Card['type'], agent: string | null): void {
  if (current.value) card.value = { type, session: current.value.id, agent } as Card;
}

async function spawn(session: string, preset: LaunchPreset): Promise<void> {
  card.value = null;
  const workspace = workspaces.value.find((item) =>
    item.sessions.some((candidate) => candidate.id === session),
  );
  const agents = sessions.value.find((item) => item.id === session)?.view?.agents ?? [];
  await props.launcher.open(
    session,
    workspace?.name || null,
    preset,
    agents.map((agent) => agent.name),
  );
}

// A discussion goes on in the main's chat: the server tells the main which item is open.
async function toMain(session: string): Promise<void> {
  card.value = null;
  props.pupitre.select({ session, agent: null });
  await nextTick();
  document.querySelector<HTMLTextAreaElement>('[data-testid="composer"]')?.focus();
}

async function askMain(session: string, text: string): Promise<void> {
  await props.chat.send({ session, agent: null }, { to: 'main' }, text, { working: [] });
  await toMain(session);
}
</script>

<template>
  <aside class="pupitre" data-testid="pupitre" aria-labelledby="pupitre-title">
    <header>
      <h2 id="pupitre-title">Pupitre</h2>
      <span class="session" data-testid="pupitre-session">{{ current?.title ?? '' }}</span>
    </header>

    <section v-if="elsewhere.length > 0" aria-labelledby="permissions-title" class="permissions">
      <h3 id="permissions-title">Other sessions' permissions</h3>
      <PermissionCard
        v-for="item in elsewhere"
        :key="item.permission.id"
        :pupitre="pupitre"
        :permission="item.permission"
        :who="item.who"
      />
    </section>

    <p v-if="notice" class="notice" role="status" data-testid="pupitre-notice">{{ notice }}</p>

    <template v-if="current">
      <section aria-labelledby="main-title">
        <h3 id="main-title">Main</h3>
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
        <PermissionCard
          v-for="permission in permissionsOf(null)"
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
      </section>

      <section aria-labelledby="waiting-title">
        <h3 id="waiting-title" class="waiting-title">
          Waiting on supervisor
          <button
            v-if="current.served && view?.waiting.length"
            type="button"
            class="next"
            data-testid="next-first"
            aria-label="Next action of the first agent waiting"
            @click="openCard('report', null)"
          >
            Next
          </button>
        </h3>
        <p v-if="!view?.waiting.length" class="muted">nothing</p>
        <ol v-else data-testid="waiting">
          <template v-for="agent in view.waiting" :key="agent.id">
            <AgentRow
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
            <div v-if="current.served" class="pin">
              <button
                type="button"
                :data-testid="`pin-up-${agent.name}`"
                :aria-label="`Move ${agent.name} up`"
                @click="pin(agent.name, -1)"
              >
                Up
              </button>
              <button
                type="button"
                :data-testid="`pin-down-${agent.name}`"
                :aria-label="`Move ${agent.name} down`"
                @click="pin(agent.name, 1)"
              >
                Down
              </button>
            </div>
          </template>
        </ol>
      </section>

      <section v-if="view?.blocked.length" aria-labelledby="blocked-title">
        <h3 id="blocked-title">Waiting on agents</h3>
        <ul data-testid="blocked">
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
          />
        </ul>
      </section>

      <section aria-labelledby="running-title">
        <h3 id="running-title">Running</h3>
        <p v-if="!view?.running.length" class="muted">nothing</p>
        <ul v-else data-testid="running">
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
          />
        </ul>
      </section>
    </template>

    <footer class="legend" data-testid="legend">{{ LEGEND }}</footer>

    <QuestionsCard
      v-if="card?.type === 'questions'"
      :key="`questions-${card.agent}`"
      :pupitre="pupitre"
      :session="card.session"
      :agent="card.agent"
      @close="card = null"
      @discuss="toMain(card.session)"
    />
    <TriageCard
      v-if="card?.type === 'triage'"
      :key="`triage-${card.agent}`"
      :pupitre="pupitre"
      :session="card.session"
      :agent="card.agent"
      @close="card = null"
      @discuss="toMain(card.session)"
      @in-main="(text) => card && askMain(card.session, text)"
    />
    <ReportCard
      v-if="card?.type === 'report'"
      :key="`report-${card.agent ?? ''}`"
      :pupitre="pupitre"
      :session="card.session"
      :agent="card.agent"
      @close="card = null"
      @done="finished"
      @answer="(agent) => card && (card = { type: 'questions', session: card.session, agent })"
      @triage="(agent) => card && (card = { type: 'triage', session: card.session, agent })"
      @spawn="(preset) => card && spawn(card.session, preset)"
      @in-main="(text) => card && askMain(card.session, text)"
    />
  </aside>
</template>

<style scoped>
.pupitre {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow-y: auto;
  padding: 0 1rem;
}
header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.6rem 0;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-size: 1rem;
}
h3 {
  margin: 1rem 0 0.4rem;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.waiting-title {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
.next {
  font: inherit;
  text-transform: none;
  letter-spacing: normal;
  border: 1px solid var(--accent);
  background: var(--field);
  color: var(--fg);
  border-radius: 4px;
  padding: 0 0.5rem;
  cursor: pointer;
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
.main {
  margin: 0;
}
.notice {
  margin: 0.6rem 0 0;
  padding: 0.3rem 0.6rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 0.85rem;
}
.pin {
  display: flex;
  gap: 0.3rem;
  margin: 0 0 0.3rem 1.6rem;
}
.pin button {
  font: inherit;
  font-size: 0.75rem;
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 4px;
  padding: 0 0.4rem;
  cursor: pointer;
}
.legend {
  margin-top: auto;
  padding: 1rem 0 0.6rem;
  font-size: 0.7rem;
  color: var(--muted);
}
</style>
