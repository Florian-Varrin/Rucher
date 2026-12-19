<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { Pupitre, Target } from '../pupitre/store.ts';
import { treeOf } from '../tree/tree.ts';
import { contextGauge } from '../pupitre/context.ts';
import { activityLine, agentWorks, contextOf, runnerOf } from './activity.ts';
import { routeInput } from './route.ts';
import { type Chat, threadKey } from './store.ts';
import { formatDuration, type StreamMode, visibleItems } from './thread.ts';
import ToolGroup from './ToolGroup.vue';
import type { ToolCall } from './tools.ts';

const props = defineProps<{ pupitre: Pupitre; chat: Chat }>();
const state = props.pupitre.state;

const session = computed(() => {
  const selected = state.selected;
  if (!selected) return null;
  for (const workspace of treeOf(state)) {
    const found = workspace.sessions.find((item) => item.id === selected.session);
    if (found) return found;
  }
  return null;
});
const agent = computed(() => {
  const name = state.selected?.agent;
  return name ? (session.value?.view?.agents.find((item) => item.name === name) ?? null) : null;
});
const target = computed<Target | null>(() =>
  session.value ? { session: session.value.id, agent: agent.value?.name ?? null } : null,
);
const targetName = computed(() => agent.value?.name ?? 'the main');
const served = computed(() => session.value?.served === true);
const thread = computed(() =>
  target.value ? props.chat.threads[threadKey(target.value)] : undefined,
);
const items = computed(() => (thread.value ? visibleItems(thread.value) : []));
const runner = computed(() =>
  target.value ? runnerOf(state, target.value.session, target.value.agent) : undefined,
);
const permissions = computed(() => runner.value?.permissions ?? []);
// An agent's runner activity comes live with agent.status; the main's with the snapshot.
const running = computed(() => {
  if (!agent.value) return runner.value !== undefined && runner.value.activity !== 'idle';
  return agentWorks(state, session.value!.id, agent.value.name);
});
const failed = computed(
  () => !agent.value && session.value?.view?.turn === 'failed' && !running.value,
);
const agentNames = computed(() => session.value?.view?.agents.map((item) => item.name) ?? []);
const working = computed(() =>
  (state.snapshot?.runners ?? []).flatMap((item) =>
    item.session === session.value?.id && item.agent !== null ? [item.agent] : [],
  ),
);

watch(
  () => (served.value && target.value ? threadKey(target.value) : undefined),
  (key) => {
    if (key && target.value) {
      props.chat.thread(target.value);
      void props.chat.open(target.value);
    }
  },
  { immediate: true },
);

function waitingOn(tool: ToolCall): boolean {
  const input = JSON.stringify(tool.input);
  return permissions.value.some(
    (permission) => permission.tool === tool.name && JSON.stringify(permission.input) === input,
  );
}

const activity = computed(() => activityLine(thread.value, running.value, permissions.value[0]));
const gauge = computed(() => {
  const found = target.value && contextOf(state, target.value.session, target.value.agent);
  return found ? contextGauge(found, !running.value) : undefined;
});

const draft = ref('');
const scroller = ref<HTMLElement | null>(null);
let stick = true;

function onScroll(): void {
  const element = scroller.value;
  if (element) stick = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
}

watch(
  () => [
    items.value.length,
    items.value.at(-1),
    activity.value,
    JSON.stringify(items.value.at(-1)),
  ],
  async () => {
    if (!stick) return;
    await nextTick();
    scroller.value?.scrollTo({ top: scroller.value.scrollHeight });
  },
);

async function send(): Promise<void> {
  if (!target.value) return;
  const routed = routeInput(draft.value, target.value.agent, agentNames.value);
  if (!routed.text) return;
  draft.value = '';
  stick = true;
  await props.chat.send(target.value, routed.target, routed.text, { working: working.value });
}

function key(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void send();
  } else if (event.key === 'Escape' && running.value && target.value) {
    event.preventDefault();
    void props.chat.interrupt(target.value);
  }
}

function setMode(mode: StreamMode): void {
  if (target.value) props.chat.setMode(target.value, mode);
}

function reasoningLabel(durationMs: number | null): string {
  const duration = formatDuration(durationMs);
  return duration ? `Reasoning · ${duration}` : 'Reasoning';
}

function contextLabel(lines: string[]): string {
  return `Context for the main · ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`;
}
</script>

<template>
  <section class="chat" aria-labelledby="chat-title" data-testid="chat">
    <header>
      <h2 id="chat-title">
        <template v-if="session">
          {{ session.title }} <span class="target">› {{ agent ? agent.name : 'main' }}</span>
        </template>
        <template v-else>No session</template>
      </h2>
      <span
        v-if="served && gauge"
        class="gauge"
        :class="{ warn: gauge.warning }"
        :title="gauge.warning ?? undefined"
        data-testid="context-gauge"
      >
        {{ gauge.warning ? `${gauge.text} · ${gauge.warning}` : gauge.text }}
      </span>
      <div v-if="served && thread" class="modes" role="group" aria-label="Stream">
        <span class="label" aria-hidden="true">Stream</span>
        <button
          v-for="mode in ['full', 'messages'] as const"
          :key="mode"
          type="button"
          :aria-pressed="thread.mode === mode"
          :data-testid="`stream-${mode}`"
          @click="setMode(mode)"
        >
          {{ mode }}
        </button>
      </div>
    </header>

    <div v-if="!session" class="empty">Pick a session in the tree.</div>
    <div v-else-if="!served" class="empty" data-testid="chat-interactive">
      This session runs in its own terminal: its chat stays there.
    </div>
    <template v-else>
      <ol
        ref="scroller"
        class="thread"
        role="log"
        aria-live="polite"
        :aria-label="`Thread of ${targetName}`"
        data-testid="thread"
        @scroll="onScroll"
      >
        <li v-if="thread?.history === 'loading'" class="notice">Loading the history…</li>
        <li
          v-for="item in items"
          :key="item.id"
          :class="item.kind"
          :data-testid="`item-${item.kind}`"
        >
          <template v-if="item.kind === 'message'">
            <details
              v-if="item.reasoning && thread?.mode === 'full'"
              class="reasoning"
              data-testid="reasoning"
            >
              <summary>{{ reasoningLabel(item.reasoning.durationMs) }}</summary>
              <p>{{ item.reasoning.text }}</p>
            </details>
            <div
              v-if="item.text"
              class="bubble"
              :class="[item.role, { streaming: item.streaming }]"
              :data-role="item.role"
              data-testid="message"
            >
              {{ item.text }}
            </div>
          </template>
          <ToolGroup v-else-if="item.kind === 'tools'" :tools="item.tools" :waiting="waitingOn" />
          <details v-else-if="item.kind === 'context'" class="context" data-testid="context">
            <summary>{{ contextLabel(item.lines) }}</summary>
            <ul>
              <li v-for="(line, index) in item.lines" :key="index">{{ line }}</li>
            </ul>
          </details>
          <p v-else role="alert">{{ item.text }}</p>
        </li>
      </ol>
      <p v-if="activity" class="activity" role="status" data-testid="activity">{{ activity }}</p>
      <p v-else-if="failed" class="activity failed" role="status" data-testid="activity">
        ⚠ turn failed
      </p>
      <form class="composer" @submit.prevent="send">
        <textarea
          v-model="draft"
          rows="3"
          :aria-label="`Message to ${targetName}`"
          :placeholder="`Message ${targetName} · @agent or @all to route · Enter sends, Shift+Enter for a new line, Esc stops`"
          data-testid="composer"
          :disabled="state.connection !== 'open'"
          @keydown="key"
        />
        <div class="actions">
          <button
            v-if="running"
            type="button"
            data-testid="interrupt"
            :aria-label="`Stop ${targetName}`"
            @click="target && chat.interrupt(target)"
          >
            Stop
          </button>
          <button
            type="submit"
            data-testid="send"
            :aria-label="`Send to ${targetName}`"
            :disabled="!draft.trim() || state.connection !== 'open'"
          >
            Send
          </button>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.gauge {
  font-family: var(--mono);
  font-size: 0.75rem;
  color: var(--muted);
}
.gauge.warn {
  color: var(--warning);
}
.chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.6rem 1rem;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-size: 1rem;
}
.target {
  color: var(--muted);
  font-weight: normal;
}
.modes {
  display: flex;
  gap: 0.25rem;
  align-items: center;
  font-size: 0.8rem;
}
.modes .label {
  color: var(--muted);
  margin-right: 0.25rem;
}
.modes button {
  border: 1px solid var(--border);
  background: none;
  color: inherit;
  border-radius: 4px;
  padding: 0.1rem 0.5rem;
  cursor: pointer;
}
.modes button[aria-pressed='true'] {
  background: var(--selected);
  border-color: var(--accent);
}
.empty {
  padding: 2rem 1rem;
  color: var(--muted);
}
.thread {
  flex: 1;
  overflow-y: auto;
  list-style: none;
  margin: 0;
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.bubble {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.bubble.user {
  align-self: flex-end;
  max-width: 80%;
  margin-left: auto;
  width: fit-content;
  background: var(--selected);
  border-radius: 8px;
  padding: 0.4rem 0.7rem;
}
.bubble.streaming::after {
  content: '▍';
  color: var(--accent);
}
.reasoning {
  font-size: 0.85rem;
  color: var(--muted);
  margin-bottom: 0.3rem;
}
.reasoning summary {
  cursor: pointer;
  width: fit-content;
}
.reasoning p {
  white-space: pre-wrap;
  border-left: 2px solid var(--border);
  margin: 0.3rem 0 0;
  padding-left: 0.6rem;
  font-style: italic;
}
.context {
  font-size: 0.8rem;
  color: var(--muted);
}
.context summary {
  cursor: pointer;
  width: fit-content;
}
.context ul {
  margin: 0.3rem 0 0;
  padding-left: 0.6rem;
  border-left: 2px solid var(--border);
  list-style: none;
  font-family: var(--mono);
  white-space: pre-wrap;
}
.notice {
  color: var(--danger);
  font-size: 0.85rem;
}
.notice p {
  margin: 0;
}
.activity {
  margin: 0;
  padding: 0.3rem 1rem;
  font-size: 0.85rem;
  color: var(--muted);
  border-top: 1px dashed var(--border);
}
.activity.failed {
  color: var(--danger);
}
.composer {
  display: flex;
  gap: 0.5rem;
  padding: 0.6rem 1rem 0.8rem;
  border-top: 1px solid var(--border);
}
textarea {
  flex: 1;
  resize: vertical;
  font: inherit;
  color: inherit;
  background: var(--field);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.4rem 0.6rem;
}
textarea:focus-visible {
  outline: 2px solid var(--accent);
}
.actions {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  justify-content: flex-end;
}
.actions button {
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 6px;
  padding: 0.3rem 0.8rem;
  cursor: pointer;
}
.actions button[type='submit']:not(:disabled) {
  background: var(--accent);
  color: var(--on-accent);
  border-color: var(--accent);
}
.actions button:disabled {
  opacity: 0.5;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
</style>
