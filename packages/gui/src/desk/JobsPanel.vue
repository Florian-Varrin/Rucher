<script setup lang="ts">
import type { PendingItem } from '@rucher/protocol';
import { computed, ref } from 'vue';
import { direction, stepOf } from '../shell/commands.ts';
import type { Notice } from '../shell/notice.ts';
import {
  activityLine,
  agentActivity,
  agentWorks,
  COMPACTING,
  contextOf,
  isCompacting,
  runnerOf,
} from '../chat/activity.ts';
import { type Chat, threadKey } from '../chat/store.ts';
import { formatTokens, requestedLine, requestedProposals } from '../launch/launch.ts';
import type { TreeSession } from '../tree/tree.ts';
import AgentRow from './AgentRow.vue';
import { contextGauge } from './context.ts';
import { jobGroups, waitingLines, waitingRows } from './jobs.ts';
import { type AgentView, statusEmoji, stepLabel } from './status.ts';
import type { Desk } from './store.ts';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  notice?: Notice | undefined;
  // The session in view.
  session?: TreeSession | undefined;
  current?: string | null | undefined;
  // The agent whose thread is being read.
  viewing?: string | undefined;
}>();
const emit = defineEmits<{ open: [item: PendingItem]; agent: [name: string] }>();
const state = props.desk.state;

const view = computed(() => props.session?.view ?? null);
const pending = computed(() => props.session?.pending ?? []);
const waiting = computed(() =>
  waitingRows(props.session?.entries ?? [], pending.value).map(({ entry, items }) => {
    const open = items.find((item) => item.id === props.current);
    return {
      key: entry.id,
      item: open ?? items[0]!,
      current: open !== undefined,
      lines: waitingLines(items[0]!, entry.what),
    };
  }),
);
const jobs = computed(() => jobGroups(view.value));
const requested = computed(() => requestedProposals(view.value));
const root = ref<HTMLElement | null>(null);

function itemOf(agent: string): PendingItem | undefined {
  return pending.value.find((item) => item.agent === agent);
}

function row(agent: AgentView) {
  const session = props.session!.id;
  const item = itemOf(agent.name);
  const thread = props.chat.threads[threadKey({ session, agent: agent.name })];
  const compacting = isCompacting(state, session, agent.name);
  const live =
    agent.status === 'running' || compacting || item?.type === 'permission'
      ? activityLine(
          thread,
          agentWorks(state, session, agent.name),
          runnerOf(state, session, agent.name)?.permissions[0],
          compacting,
        )
      : null;
  const gauge = contextOf(state, session, agent.name);
  const tokens = agent.contextTokens ?? gauge?.tokens;
  const warning = gauge && contextGauge(gauge, !agentWorks(state, session, agent.name)).warning;
  const mark =
    item?.type === 'permission' ? '⏸' : statusEmoji(agent.blocked ? 'blocked' : agent.status);
  return {
    mark,
    // A running status outlives its runner; only the runner says a turn is on.
    spins:
      state.connection === 'open' &&
      mark === statusEmoji('running') &&
      agentActivity(state, session, agent.name) === 'working',
    what: compacting ? COMPACTING : (agent.doing ?? agent.status),
    running: agent.status === 'running' && !agent.blocked,
    waits: item !== undefined,
    context: tokens === undefined || tokens === null ? null : formatTokens(tokens),
    warning: warning ?? null,
    title: [agent.kind, agent.runTag, stepLabel(agent), agent.actionText, agent.note, live, warning]
      .filter(Boolean)
      .join(' · '),
    unread: props.chat.seen.unread(threadKey({ session, agent: agent.name })),
    selected: props.viewing === agent.name,
  };
}

function rows(): HTMLElement[] {
  return [...(root.value?.querySelectorAll<HTMLElement>('button.row') ?? [])];
}

// A job with no open agent has no row to take the focus.
function focus(job?: string): void {
  const group = job && root.value?.querySelector<HTMLElement>(`[data-testid="job-${job}"]`);
  const target = group ? (group.querySelector<HTMLElement>('button.row') ?? group) : rows()[0];
  (target ?? root.value)?.focus();
}

defineExpose({ focus });

function move(event: KeyboardEvent): void {
  const way = direction(event);
  if (way !== 'up' && way !== 'down') return;
  const all = rows();
  all[all.indexOf(event.target as HTMLElement) + stepOf(way)]?.focus();
  event.preventDefault();
}
</script>

<template>
  <aside
    ref="root"
    class="jobs"
    data-testid="jobs"
    aria-label="Waiting on you and jobs"
    tabindex="-1"
    @keydown="move"
  >
    <p v-if="notice?.state.text" class="notice" role="status" data-testid="desk-notice">
      {{ notice.state.text }}
    </p>
    <template v-if="session">
      <section aria-labelledby="waiting-title">
        <h2 id="waiting-title" :class="{ waits: waiting.length > 0 }">
          <span data-testid="waiting-title">{{
            pending.length > 0 ? 'Waiting on you' : 'Nothing waiting'
          }}</span>
          <span v-if="waiting.length > 0" data-testid="waiting-count">{{ waiting.length }}</span>
        </h2>
        <ul data-testid="waiting">
          <li v-for="{ key, item, current: open, lines } in waiting" :key="key">
            <button
              type="button"
              class="row"
              :data-testid="`item-${item.id}`"
              :data-type="item.type"
              :title="item.text"
              :aria-current="open ? 'true' : undefined"
              @click="emit('open', item)"
            >
              <span class="work">{{ lines.work }}</span>
              <span class="what">{{ lines.what }}</span>
            </button>
          </li>
        </ul>
        <p
          v-for="proposal in requested"
          :key="proposal.id"
          class="requested"
          :data-testid="`launch-proposal-requested-${proposal.id}`"
        >
          {{ requestedLine(proposal) }}
        </p>
      </section>
      <section v-if="jobs.length > 0" aria-labelledby="jobs-title">
        <h2 id="jobs-title">Jobs</h2>
        <div
          v-for="job in jobs"
          :key="job.key"
          class="job"
          :data-testid="`job-${job.key}`"
          tabindex="-1"
        >
          <h3 :title="job.title">{{ job.title }}</h3>
          <ul>
            <AgentRow
              v-for="agent in job.agents"
              :key="agent.id"
              :agent="agent"
              v-bind="row(agent)"
              @open="emit('agent', agent.name)"
            />
            <li
              v-for="done in job.finished"
              :key="done.name"
              class="finished"
              :data-testid="`finished-${done.name}`"
            >
              <span class="mark" aria-label="finished">✓</span>
              <span class="kind">[{{ done.abbr }}]</span>
              <span class="name">{{ done.name }}</span>
            </li>
          </ul>
        </div>
      </section>
    </template>
  </aside>
</template>

<style scoped>
.jobs {
  height: 100%;
  box-sizing: border-box;
  overflow-y: auto;
  padding: 24px 12px;
  background: var(--panel);
}
h2 {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin: 0 0 4px;
  padding: 0 10px 8px;
  font-size: var(--fs-xl);
  font-weight: 600;
  white-space: nowrap;
  color: var(--muted);
}
#waiting-title:not(.waits) {
  margin-bottom: 0;
}
h2.waits {
  color: var(--accent);
}
section + section,
.job + .job {
  margin-top: 4px;
}
#jobs-title {
  padding-top: 20px;
  color: var(--fg-2);
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.row {
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: none;
  text-align: left;
}
.row:hover {
  background: var(--hover);
}
.row[aria-current='true'] {
  background: var(--selected);
}
.row:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
.work,
.what,
h3 {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.work {
  font-weight: 500;
}
.what {
  color: var(--muted);
  font-size: var(--fs-l);
}
h3 {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: 500;
}
[data-testid='waiting'] {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.job {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px 12px;
}
.job ul {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0 -8px;
}
.finished {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 5px 8px;
  color: var(--muted);
}
.mark {
  flex: none;
  width: 20px;
  text-align: center;
  font-size: var(--fs);
}
.kind {
  font-family: var(--mono);
  font-size: var(--fs);
}
.name {
  font-weight: 500;
}
.requested,
.notice {
  margin: 4px 0;
  padding: 0 10px;
  color: var(--muted);
}
.notice {
  margin-bottom: 10px;
  color: var(--fg);
}
</style>
