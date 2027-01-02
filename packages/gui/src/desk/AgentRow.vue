<script setup lang="ts">
import type { RoomHeavy } from '@rucher/protocol';
import { computed, ref } from 'vue';
import HeavyTag from './HeavyTag.vue';
import StartNow from './StartNow.vue';
import type { AgentView } from './status.ts';

const props = defineProps<{
  agent: AgentView;
  mark: string;
  spins: boolean;
  // What it does or waits for.
  what: string;
  waits: boolean;
  // Why nothing runs it.
  cause: string | null;
  running: boolean;
  context: string | null;
  heavy?: RoomHeavy | undefined;
  // Why it waits for room, in one sentence.
  wait?: string | undefined;
  warning: string | null;
  title: string;
  unread: boolean;
  selected: boolean;
  // A forced start is under way.
  starting?: boolean | undefined;
  pause?: boolean | undefined;
  resume?: boolean | undefined;
}>();
const emit = defineEmits<{ open: []; start: []; pause: []; resume: [] }>();

const row = ref<HTMLButtonElement | null>(null);

// The sentence of the wait says it better.
const said = computed(() => (props.agent.waitingForRoom && props.wait ? '' : props.what));
const label = computed(() => {
  const { agent, cause, what, heavy, wait, unread } = props;
  const state = cause
    ? `${what}: ${cause}`
    : agent.waitingForRoom || agent.role
      ? said.value
      : agent.status;
  return [
    `Agent ${agent.name}`,
    agent.kind,
    state,
    wait,
    agent.compactionsText,
    heavy && [heavy.word, heavy.reason].filter(Boolean).join(': '),
    agent.contextHint,
    unread && 'unread',
  ]
    .filter(Boolean)
    .join(', ');
});

// The tag's last part is the effort: a narrow row cuts what comes before it.
const tag = computed(() => {
  const text = props.agent.runLabel ?? props.agent.runTag ?? '';
  const at = text.lastIndexOf('·');
  return at < 0 ? { head: '', tail: text } : { head: text.slice(0, at), tail: text.slice(at) };
});
</script>

<template>
  <li
    :data-agent="agent.name"
    :data-testid="`agent-${agent.name}`"
    :data-status="agent.status"
    :data-state="agent.state"
  >
    <button
      ref="row"
      type="button"
      class="row agent"
      :class="{
        selected,
        quiet: !running && !waits,
        held: agent.blocked || agent.state === 'paused',
      }"
      :aria-label="label"
      :title="title"
      @click="emit('open')"
    >
      <span class="line">
        <span class="mark" :class="{ spins }" aria-hidden="true"
          ><span class="glyph">{{ mark }}</span></span
        >
        <span class="kind">[{{ agent.abbr }}]</span>
        <span class="name">{{ agent.name }}</span>
        <HeavyTag v-if="heavy" :heavy="heavy" :data-testid="`heavy-${agent.name}`" />
        <span
          v-if="unread"
          class="unread"
          data-testid="agent-unread"
          title="New reply"
          aria-hidden="true"
        ></span>
        <span
          class="what"
          :class="{ waits, running, room: agent.waitingForRoom }"
          data-testid="agent-what"
          >{{ said }}</span
        >
      </span>
      <span class="line second">
        <span class="tag"
          ><span class="head">{{ tag.head }}</span
          ><span class="tail">{{ tag.tail }}</span></span
        >
        <span
          v-if="agent.compactionsText"
          class="compactions"
          :data-testid="`compactions-${agent.name}`"
          >{{ agent.compactionsText }}</span
        >
        <span
          v-if="context"
          class="context"
          :class="{ warn: warning || agent.contextHint }"
          :data-testid="`context-${agent.name}`"
          :title="agent.contextHint ?? undefined"
          >{{ context }}</span
        >
        <span v-if="cause" class="cause" :data-testid="`cause-${agent.name}`">{{ cause }}</span>
        <span v-if="wait" class="wait" :data-testid="`wait-${agent.name}`">{{ wait }}</span>
      </span>
    </button>
    <StartNow
      v-if="agent.forceStart && !starting"
      :id="agent.name"
      class="force"
      :name="agent.name"
      :question="agent.forceStart.question"
      :home="row"
      @start="emit('start')"
    />
    <p v-if="pause || resume" class="hold">
      <button
        v-if="pause"
        type="button"
        data-testid="pause-agent"
        :aria-label="`Pause ${agent.name}`"
        @click="emit('pause')"
      >
        Pause
      </button>
      <button
        v-if="resume"
        type="button"
        data-testid="resume-agent"
        :aria-label="`Resume ${agent.name}`"
        @click="emit('resume')"
      >
        Resume
      </button>
    </p>
    <slot :home="row" />
  </li>
</template>

<style scoped>
.row {
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: 8px;
  background: none;
  text-align: left;
}
.row:hover {
  background: var(--hover);
}
.row.selected {
  background: var(--selected);
}
.row:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
.force {
  padding: 2px 8px 4px 34px;
}
.hold {
  margin: 0;
  padding: 0 8px 4px 34px;
}
.hold button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  cursor: pointer;
}
.quiet,
.held {
  color: var(--muted);
}
.line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.mark {
  flex: none;
  width: 20px;
  text-align: center;
  font-size: var(--fs);
}
.held .mark {
  opacity: 0.6;
}
/* The hidden glyph keeps the mark's box and baseline, so the row does not move. */
.spins {
  position: relative;
}
.spins .glyph {
  visibility: hidden;
}
.spins::after {
  content: '';
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  width: 12px;
  height: 12px;
  margin: auto;
  border: 2px solid var(--border-strong);
  border-top-color: var(--fg-2);
  border-radius: 50%;
  animation: spin 1s steps(12) infinite;
}
@keyframes spin {
  to {
    transform: rotate(1turn);
  }
}
.kind {
  flex: none;
  font-family: var(--mono);
  color: var(--muted);
  font-size: var(--fs);
}
.name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.what {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  font-size: var(--fs);
  color: var(--muted);
}
/* The level is at its end: it wraps rather than be cut. */
.what.room {
  white-space: normal;
}
.what.running {
  color: var(--fg-2);
}
.what.waits {
  color: var(--accent);
}
.second {
  flex-wrap: wrap;
  column-gap: 8px;
  padding-left: 26px;
  font-size: var(--fs);
  color: var(--muted);
}
.tag {
  flex: 1 1 auto;
  display: flex;
  min-width: 0;
  white-space: nowrap;
}
.head {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tail {
  flex: none;
}
.compactions,
.context {
  flex: none;
}
.wait {
  flex-basis: 100%;
  overflow-wrap: anywhere;
}
.cause {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--warning);
}
.warn {
  color: var(--warning);
}
.unread {
  flex: none;
  align-self: center;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--unread);
}
</style>
