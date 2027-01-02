<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import { isCompacting, runnerOf, targetRuns, capabilitiesOf } from '../chat/activity.ts';
import QueuedMessages from '../chat/QueuedMessages.vue';
import { type Chat, threadKey } from '../chat/store.ts';
import ThreadPane from '../chat/ThreadPane.vue';
import { queueOf } from '../chat/thread.ts';
import { isMine, itemOf } from '../desk/jobs.ts';
import type { Desk } from '../desk/store.ts';
import type { TreeSession } from '../tree/tree.ts';
import { createRead, onChanged } from './read.ts';
import { createPlanView } from './plan.ts';
import type { Modal } from './store.ts';

// An agent's thread, to read: it is written to from the session, by its name.
const props = defineProps<{
  desk: Desk;
  chat: Chat;
  modal: Modal;
  session: TreeSession;
  name: string;
}>();
const emit = defineEmits<{ plan: []; report: []; item: [id: string]; close: [] }>();
const state = props.desk.state;
const target = { session: props.session.id, agent: props.name };

const agent = computed(() => props.session.view?.agents.find((item) => item.name === props.name));
// A finished agent is listed by name only; its report stays readable.
const finished = computed(() =>
  props.session.view?.jobs.some((job) => job.finished.some((done) => done.name === props.name)),
);
const served = computed(() => props.session.served === true);
// The item the agent waits on, else what one that asks nothing still takes.
const actions = computed(
  () =>
    itemOf(props.session.pending, props.name) ??
    props.session.aside?.find((item) => item.agent === props.name),
);
const leftTo = computed(() =>
  actions.value && !isMine(actions.value) ? (agent.value?.expected ?? 'job’s owner') : null,
);
const thread = computed(() => props.chat.threads[threadKey(target)]);
const runner = computed(() => runnerOf(state, target.session, target.agent));
const running = computed(() => targetRuns(state, target.session, target.agent));
const compacting = computed(
  () => thread.value?.compactAsked === true || isCompacting(state, target.session, target.agent),
);
const canCompact = computed(
  () => served.value && runner.value?.compact === true && !compacting.value,
);
const mode = computed(() => thread.value?.mode ?? 'messages');
const takesFocus = computed(
  () => capabilitiesOf(state, target.session, target.agent)?.compactFocus !== false,
);

const brief = createRead<MethodResult<'agent.context'>>(() =>
  props.desk.agentContext(target.session, target.agent),
);
const briefOpen = ref(false);
const plans = createPlanView(props.desk, props.modal, target.session, target.agent);
const hasPlan = computed(() => plans.state.plan !== null);
const confirmDrop = ref(false);
const error = ref<string | null>(null);
const root = ref<HTMLElement | null>(null);

const doing = computed(() => {
  const told = agent.value;
  if (!told) return '';
  return told.stopped ? `${told.state}: ${told.stopped.cause}` : (told.actionText ?? told.status);
});

function focus(): void {
  root.value?.querySelector<HTMLElement>('[data-testid="thread"]')?.focus();
}

function toggleStream(): void {
  props.chat.setMode(target, mode.value === 'full' ? 'messages' : 'full');
}

function toggleBrief(): void {
  briefOpen.value = !briefOpen.value;
  if (briefOpen.value) void brief.load();
}

const compactFocus = ref('');

function compact(): void {
  if (!canCompact.value) return;
  const wanted = compactFocus.value.trim();
  compactFocus.value = '';
  void props.chat.compact(target, wanted || undefined, running.value);
}

async function drop(): Promise<void> {
  if (!confirmDrop.value) {
    confirmDrop.value = true;
    return;
  }
  confirmDrop.value = false;
  try {
    await props.desk.closeAgent(target.session, target.agent);
    emit('close');
  } catch (caught) {
    error.value = (caught as Error).message;
  }
}

const stopPlans = onChanged(props.desk, () => void plans.load());
watch(
  () => !served.value,
  (terminal) => props.chat.follow(terminal ? target : null),
);
onMounted(() => {
  props.chat.thread(target);
  props.chat.over(target);
  void props.chat.open(target);
  // A terminal's transcript has no live stream.
  if (!served.value) props.chat.follow(target);
  void plans.load();
  void nextTick(focus);
});
onBeforeUnmount(() => {
  stopPlans();
  props.chat.over(null);
  props.chat.follow(served.value ? null : { session: target.session, agent: null });
});

function keydown(event: KeyboardEvent): void {
  if (event.altKey && event.code === 'KeyX' && running.value && served.value) {
    event.preventDefault();
    void props.chat.interrupt(target);
  }
}

defineExpose({
  keydown,
  focus,
  // True when this layer took the Esc.
  escape(): boolean {
    const open = briefOpen.value || confirmDrop.value;
    briefOpen.value = false;
    confirmDrop.value = false;
    return open;
  },
});
</script>

<template>
  <div ref="root" class="view" data-testid="agent-thread">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div v-if="briefOpen" class="brief" data-testid="agent-mission">
      <p v-if="brief.state.error" class="error">{{ brief.state.error }}</p>
      <p>{{ brief.state.data?.mission ?? brief.state.data?.task ?? 'No brief.' }}</p>
      <ul v-if="brief.state.data?.attachments.length">
        <li v-for="(part, index) in brief.state.data.attachments" :key="index">
          {{ part.title }}{{ part.bytes != null ? ` · ${part.bytes} B` : ''
          }}{{ part.missing ? ' · missing' : '' }}
        </li>
      </ul>
    </div>
    <ThreadPane
      :desk="desk"
      :chat="chat"
      :target="target"
      :thread="thread"
      :target-name="name"
      agent
      :interactive="!served"
      :served="served"
      :running="running"
      :permissions="runner?.permissions ?? []"
      :compacting="compacting"
    />
    <QueuedMessages
      :messages="thread ? queueOf(thread) : []"
      :name="name"
      :running="running"
      @withdraw="(id) => chat.withdraw(target, id)"
    />
    <footer>
      <p data-testid="agent-thread-foot">
        <template v-if="served">To write to it: @{{ name }} in the session</template>
        <template v-else>This session runs in its terminal.</template>
      </p>
      <div class="tools">
        <span class="meta">
          <template v-if="agent">
            {{ agent.kind }} · {{ doing }}
            <template v-if="agent.runTag"> · {{ agent.runLabel ?? agent.runTag }}</template>
          </template>
          <template v-else>{{ finished ? 'Finished' : 'No longer listed' }}</template>
        </span>
        <button
          type="button"
          data-testid="agent-brief"
          :aria-expanded="briefOpen"
          @click="toggleBrief"
        >
          Brief
        </button>
        <button
          v-if="actions"
          type="button"
          data-testid="agent-actions"
          @click="emit('item', actions.id)"
        >
          Actions<template v-if="leftTo"> · left to the {{ leftTo }}</template>
        </button>
        <button v-if="hasPlan" type="button" data-testid="agent-plan" @click="emit('plan')">
          Plan
        </button>
        <button
          v-if="agent?.reportPath || finished"
          type="button"
          data-testid="agent-report"
          @click="emit('report')"
        >
          Report
        </button>
        <button
          type="button"
          data-testid="agent-stream"
          :aria-pressed="mode === 'full'"
          @click="toggleStream"
        >
          Full stream
        </button>
        <button
          v-if="running && served"
          type="button"
          data-testid="agent-stop"
          @click="chat.interrupt(target)"
        >
          Pause · Alt+X
        </button>
        <template v-if="canCompact">
          <button type="button" data-testid="compact" @click="compact">Compact</button>
          <input
            v-if="takesFocus"
            v-model="compactFocus"
            class="focus"
            data-testid="agent-compact-focus"
            placeholder="Compact focus"
            aria-label="Optional compact focus"
            @keydown.enter.prevent="compact"
          />
        </template>
        <button
          v-if="agent && served"
          type="button"
          class="danger"
          data-testid="drop-agent"
          @click="drop"
          @blur="confirmDrop = false"
        >
          {{ confirmDrop ? 'Confirm: drop this agent' : 'Drop this agent' }}
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped src="./view.css"></style>
<style scoped>
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 14px;
  font-size: var(--fs);
  color: var(--muted);
}
.meta {
  flex-basis: 100%;
}
.tools button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
}
.tools button:hover:not(:disabled) {
  color: var(--fg-strong);
}
.tools button[aria-pressed='true'],
.tools button[aria-expanded='true'] {
  color: var(--fg-strong);
  text-decoration: underline;
}
.tools button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.focus {
  width: 9rem;
  padding: 0 8px;
  font-size: var(--fs);
}
.tools .danger {
  color: var(--danger);
}
.brief {
  flex: none;
  max-height: 30%;
  overflow-y: auto;
  white-space: pre-wrap;
}
.view :deep(.thread) {
  background: transparent;
  padding: 0;
  outline: none;
}
.view :deep(.thread:focus-visible) {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
</style>
