<script setup lang="ts">
import type { PendingItem } from '@rucher/protocol';
import { computed, nextTick, onUpdated, ref, watch } from 'vue';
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
import ApplyPanel from './ApplyPanel.vue';
import ApplyReports from './ApplyReports.vue';
import { contextGauge } from './context.ts';
import { createHold } from './hold.ts';
import JobDone from './JobDone.vue';
import Permissions from './Permissions.vue';
import { isMine, itemOf, type JobGroup, jobGroups, waitingLines, waitingRows } from './jobs.ts';
import { isResuming, type StoppedAgent, stopsLine } from './resume.ts';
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
const emit = defineEmits<{
  open: [item: PendingItem];
  agent: [name: string];
  plan: [agent: string];
}>();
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
const stops = computed(() => (state.connection === 'open' ? stopsLine(state.stops) : null));
// A line that only reports a resume under way asks nothing.
const offers = computed(() => (stops.value?.count ?? 0) > 0);
const waitingCount = computed(() => waiting.value.length + (offers.value ? 1 : 0));
const choosing = ref(false);
const choices = computed(() =>
  state.stops.agents.map((item) => ({
    ...item,
    resuming: isResuming(state.stops, item),
    where: state.sessions.find((session) => session.id === item.session)?.name ?? item.session,
  })),
);

const listed = computed(() => choosing.value && choices.value.length > 0);

async function resume(one?: StoppedAgent): Promise<void> {
  try {
    const failed = await props.desk.stops.resume(one);
    if (failed.length > 0) props.notice?.show(failed.join(' · '));
  } catch (error) {
    props.notice?.show((error as Error).message);
  }
}
const jobs = computed(() => jobGroups(view.value));
const unclaimed = computed(() => view.value?.permissions ?? []);
const requested = computed(() => requestedProposals(view.value));
const root = ref<HTMLElement | null>(null);

// The other sections keep their height, so that what a gesture changes there moves nothing.
const hold = createHold();
watch(
  hold.held,
  (held) => {
    for (const section of root.value?.querySelectorAll<HTMLElement>(':scope > section') ?? []) {
      const height = held ? `${section.offsetHeight}px` : '';
      Object.assign(section.style, {
        height,
        boxSizing: held ? 'border-box' : '',
        overflow: held ? 'hidden' : '',
      });
    }
  },
  { flush: 'sync' },
);

// By `session/agent`, until what follows the request is read.
const starting = ref(new Set<string>());

async function startNow(agent: string): Promise<void> {
  const session = props.session!.id;
  starting.value.add(`${session}/${agent}`);
  try {
    const told = await props.desk.stops.startNow({ session, agent });
    if (told.length > 0) props.notice?.show(told.join(' · '));
    await props.desk.refresh();
  } catch (error) {
    props.notice?.show((error as Error).message);
  } finally {
    starting.value.delete(`${session}/${agent}`);
  }
}

async function resumeLead(job: number): Promise<void> {
  try {
    await props.desk.resumeJob(props.session!.id, job);
  } catch (error) {
    props.notice?.show((error as Error).message);
  }
}

// The waiting item that asks who leads a job.
const leadItem = (job: number) => pending.value.find((item) => item.id === `lead:${job}`);

function row(agent: AgentView, job: JobGroup) {
  const session = props.session!.id;
  const item = itemOf(pending.value, agent.name);
  const thread = props.chat.threads[threadKey({ session, agent: agent.name })];
  const stopped = agent.stopped ? agent.state : undefined;
  const compacting = !stopped && isCompacting(state, session, agent.name);
  const live =
    !stopped && (agent.status === 'running' || compacting || item?.type === 'permission')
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
  const mark = stopped
    ? stopped === 'paused'
      ? '⏸'
      : '⚠️'
    : item?.type === 'permission'
      ? '⏸'
      : agent.planApproved
        ? '✅'
        : statusEmoji(agent.blocked ? 'blocked' : agent.status);
  return {
    mark,
    // A running status outlives its runner; only the runner says a turn is on.
    spins:
      state.connection === 'open' &&
      mark === statusEmoji('running') &&
      agentActivity(state, session, agent.name) === 'working',
    what:
      job.leader?.name === agent.name
        ? job.leader.state
        : (stopped ?? (compacting ? COMPACTING : (agent.doing ?? agent.status))),
    cause: agent.stopped?.cause ?? null,
    running: !stopped && agent.status === 'running' && !agent.blocked,
    waits: !stopped && item !== undefined && isMine(item),
    context: tokens === undefined || tokens === null ? null : formatTokens(tokens),
    warning: warning ?? null,
    title: [
      agent.kind,
      agent.runTag,
      stepLabel(agent),
      stopped && `${stopped}: ${agent.stopped!.cause}`,
      agent.actionText,
      agent.note,
      live,
      warning,
    ]
      .filter(Boolean)
      .join(' · '),
    unread: props.chat.seen.unread(threadKey({ session, agent: agent.name })),
    selected: props.viewing === agent.name,
  };
}

function buttons(selector: string): HTMLElement[] {
  return [...(root.value?.querySelectorAll<HTMLElement>(selector) ?? [])];
}

function rows(): HTMLElement[] {
  return buttons(
    '.choices button, button.row, button.progress, .permissions button, .job-done button, .lead button, .applies button:not(:disabled), .reports button',
  );
}

// Where a gesture left the focus: that row may leave in its turn.
let kept: HTMLElement | null = null;
onUpdated(() => {
  if (!kept || kept.isConnected) return;
  const active = document.activeElement;
  kept = active && active !== document.body ? null : (rows()[0] ?? root.value);
  kept?.focus();
});

// A gesture of the stopped line may remove the button it came from, at once or once it ends.
async function keepFocus(gesture: () => unknown): Promise<void> {
  const from = document.activeElement as HTMLElement;
  const held = root.value?.querySelector('[data-testid="stopped"]')?.contains(from);
  const at = buttons('.stopped button.row').indexOf(from);
  async function restore(): Promise<void> {
    await nextTick();
    const active = document.activeElement;
    if (!held || from.isConnected || (active && active !== document.body)) return;
    const left = buttons('.stopped button.row');
    kept = left[Math.min(at, left.length - 1)] ?? rows()[0] ?? root.value;
    kept?.focus();
  }
  const done = gesture();
  await restore();
  await done;
  await restore();
}

// The button goes once the orchestrator is back.
async function keepLead(job: string, gesture: () => Promise<void>): Promise<void> {
  const from = document.activeElement as HTMLElement;
  await gesture();
  await nextTick();
  const active = document.activeElement;
  if (!from.isConnected && (!active || active === document.body)) focus(job);
}

// A job with no open agent has no row to take the focus.
function focus(job?: string): void {
  const group = job && root.value?.querySelector<HTMLElement>(`[data-testid="job-${job}"]`);
  // A refused end is read from its control.
  const refused = group && group.querySelector('[data-testid="job-missing"]');
  const target = group
    ? (group.querySelector<HTMLElement>(refused ? '.job-done button' : 'button.row') ?? group)
    : rows()[0];
  (target ?? root.value)?.focus();
}

defineExpose({ focus });

function move(event: KeyboardEvent): void {
  const way = direction(event);
  if (way !== 'up' && way !== 'down') return;
  const all = rows();
  const from = event.target as HTMLElement;
  const at = all.indexOf(from);
  // An entry's row is not in the list: its place in the page says what comes next.
  const follows = (one: HTMLElement) =>
    (from.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const next =
    at >= 0
      ? all[at + stepOf(way)]
      : stepOf(way) > 0
        ? all.find(follows)
        : all.findLast((one) => !follows(one));
  next?.focus();
  event.preventDefault();
}
</script>

<template>
  <aside
    ref="root"
    class="jobs"
    :class="{ held: hold.held.value }"
    data-testid="jobs"
    aria-label="Waiting on you and jobs"
    tabindex="-1"
    @keydown="move"
  >
    <p v-if="notice?.state.text" class="notice" role="status" data-testid="desk-notice">
      {{ notice.state.text }}
    </p>
    <template v-if="session || stops">
      <section aria-labelledby="waiting-title">
        <h2 id="waiting-title" :class="{ waits: waitingCount > 0 }">
          <span data-testid="waiting-title">{{
            waiting.length > 0 || offers ? 'Waiting on you' : 'Nothing waiting'
          }}</span>
          <span v-if="waitingCount > 0" data-testid="waiting-count">{{ waitingCount }}</span>
        </h2>
        <div v-if="stops" class="stopped" data-testid="stopped">
          <p data-testid="stopped-line">{{ stops.text }}</p>
          <p v-if="stops.count > 0 || listed" class="choices">
            <button
              type="button"
              data-testid="resume-all"
              :aria-disabled="stops.count === 0"
              @click="keepFocus(() => resume())"
            >
              {{ stops.count === 1 ? 'Resume' : 'Resume all' }}
            </button>
            <button
              type="button"
              data-testid="resume-choose"
              :aria-expanded="choosing"
              @click="choosing = !choosing"
            >
              Choose…
            </button>
            <button
              type="button"
              data-testid="resume-later"
              :aria-disabled="stops.count === 0"
              @click="keepFocus(() => desk.stops.putOff())"
            >
              Later
            </button>
          </p>
          <template v-if="listed">
            <ul data-testid="resume-choices">
              <li v-for="choice in choices" :key="`${choice.session}/${choice.agent}`">
                <button
                  type="button"
                  class="row"
                  :data-testid="`resume-${choice.agent}`"
                  :aria-disabled="choice.resuming"
                  @click="keepFocus(() => resume(choice))"
                >
                  <span class="work">{{ choice.agent }}</span>
                  <span class="what"
                    >{{ choice.where }} · {{ choice.resuming ? 'Resuming…' : 'Resume' }}</span
                  >
                </button>
              </li>
            </ul>
            <p v-for="out in state.stops.leftOut" :key="out.reason" class="left-out">
              {{ out.count }} left out: {{ out.reason }}
            </p>
          </template>
        </div>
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
      <ApplyPanel
        v-if="session"
        :key="session.id"
        :desk="desk"
        :session="session.id"
        :hold="hold"
        @lost="root?.focus({ preventScroll: true })"
      />
      <section v-if="jobs.length > 0 || unclaimed.length > 0" aria-labelledby="jobs-title">
        <h2 id="jobs-title">Jobs</h2>
        <Permissions
          v-if="unclaimed.length > 0"
          :desk="desk"
          :session="session!.id"
          :permissions="unclaimed"
          waiting
          @failed="notice?.show($event)"
        />
        <div
          v-for="job in jobs"
          :key="job.key"
          class="job"
          :data-testid="`job-${job.key}`"
          tabindex="-1"
        >
          <h3 :title="job.title">{{ job.title }}</h3>
          <button
            v-if="job.progress?.plan"
            type="button"
            class="progress"
            data-testid="job-progress"
            :aria-label="`${job.progress.text} of ${job.title}, open the graph`"
            @click="emit('plan', job.progress.plan)"
          >
            {{ job.progress.text }} ›
          </button>
          <p v-else-if="job.progress" class="progress" data-testid="job-progress">
            {{ job.progress.text }}
          </p>
          <Permissions
            v-if="job.view?.permissions"
            :desk="desk"
            :session="session!.id"
            :permissions="job.view.permissions"
            @failed="notice?.show($event)"
          />
          <JobDone
            v-if="job.view"
            :desk="desk"
            :session="session!.id"
            :job="job.view"
            @agent="emit('agent', $event)"
          />
          <p
            v-if="job.leader && !job.agents.some((agent) => agent.name === job.leader!.name)"
            class="nobody"
            data-testid="job-leader"
          >
            {{ job.leader.state }}
          </p>
          <ul class="agents">
            <AgentRow
              v-for="agent in job.agents"
              :key="agent.id"
              :agent="agent"
              v-bind="row(agent, job)"
              @open="emit('agent', agent.name)"
              :starting="starting.has(`${session!.id}/${agent.name}`)"
              @start="startNow(agent.name)"
            />
            <li v-if="job.leader && (job.leader.resume || leadItem(job.id!))" class="lead">
              <button
                v-if="job.leader.resume"
                type="button"
                data-testid="lead-resume"
                :aria-label="`Resume the orchestrator of ${job.title}`"
                @click="keepLead(job.key, () => resumeLead(job.id!))"
              >
                Resume
              </button>
              <button
                v-if="leadItem(job.id!)"
                type="button"
                data-testid="lead-decide"
                :aria-label="`Decide who leads ${job.title}`"
                @click="emit('open', leadItem(job.id!)!)"
              >
                Lead it from the session…
              </button>
            </li>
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
      <template v-if="session">
        <ApplyReports
          :key="session.id"
          :desk="desk"
          :session="session.id"
          :hold="hold"
          @lost="root?.focus({ preventScroll: true })"
        />
        <!-- Keeps the panel from scrolling back when what is below gets shorter. -->
        <div v-if="hold.held.value" class="room"></div>
      </template>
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
.progress {
  align-self: flex-start;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  font-size: var(--fs-l);
  text-align: left;
}
button.progress:hover {
  color: var(--fg-strong);
}
button.progress:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
/* Rows reach past the job's edges, so that their text sits on them. */
.job .agents {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0 -8px;
}
.lead {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 8px 4px 34px;
}
.lead button {
  padding: 2px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
  font-size: var(--fs);
}
.lead button:hover {
  background: var(--hover);
}
.lead button:focus-visible {
  outline: 2px solid var(--focus);
}
.nobody {
  margin: 0;
  color: var(--muted);
  font-size: var(--fs-l);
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
/* Or the browser scrolls after what changes inside a held section. */
.jobs.held {
  overflow-anchor: none;
}
.room {
  height: 100%;
}
.stopped {
  margin-bottom: 4px;
}
.stopped p {
  margin: 0;
  padding: 4px 10px;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.choices button {
  padding: 3px 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
}
.choices button:hover {
  background: var(--hover);
}
.choices button:focus-visible {
  outline: 2px solid var(--focus);
}
.stopped ul {
  padding-left: 12px;
}
.stopped button[aria-disabled='true'] {
  color: var(--muted);
  cursor: default;
}
.left-out {
  color: var(--muted);
  font-size: var(--fs);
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
