<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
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
  points?: { count: string; text: string } | undefined;
  // What it needs to start, and why it waits now.
  wait?: string | undefined;
  warning: string | null;
  title: string;
  unread: boolean;
  selected: boolean;
  // A forced start is under way.
  starting?: boolean | undefined;
}>();
const emit = defineEmits<{ open: []; start: [] }>();

const asking = ref(false);
const offer = ref<HTMLButtonElement | null>(null);
const cancel = ref<HTMLButtonElement | null>(null);
const block = ref<HTMLElement | null>(null);
const row = ref<HTMLButtonElement | null>(null);

function start(): void {
  asking.value = false;
  row.value?.focus();
  emit('start');
}

// Before the block leaves the page, while it can still be asked where the focus is.
watch(
  () => props.agent.forceStart !== undefined,
  (offered) => {
    if (offered) return;
    asking.value = false;
    if (block.value?.contains(document.activeElement)) row.value?.focus();
  },
);

async function ask(wanted: boolean): Promise<void> {
  asking.value = wanted;
  await nextTick();
  (wanted ? cancel : offer).value?.focus();
}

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
      :class="{ selected, quiet: !running && !waits, held: agent.blocked }"
      :aria-label="`Agent ${agent.name}, ${agent.kind}, ${
        cause ? `${what}: ${cause}` : agent.waitingForRoom || agent.role ? what : agent.status
      }${wait ? `, ${wait}` : ''}${
        agent.compactionsText ? `, ${agent.compactionsText}` : ''
      }${points ? `, ${points.text}` : ''}${
        agent.contextHint ? `, ${agent.contextHint}` : ''
      }${unread ? ', unread' : ''}`"
      :title="title"
      @click="emit('open')"
    >
      <span class="line">
        <span class="mark" :class="{ spins }" aria-hidden="true"
          ><span class="glyph">{{ mark }}</span></span
        >
        <span class="kind">[{{ agent.abbr }}]</span>
        <span class="name">{{ agent.name }}</span>
        <span
          v-if="unread"
          class="unread"
          data-testid="agent-unread"
          title="Unread messages"
          aria-hidden="true"
        ></span>
        <span
          class="what"
          :class="{ waits, running, room: agent.waitingForRoom }"
          data-testid="agent-what"
          >{{ what }}</span
        >
      </span>
      <span class="line second">
        <span class="tag"
          ><span class="head">{{ tag.head }}</span
          ><span class="tail">{{ tag.tail }}</span></span
        >
        <span
          v-if="points"
          class="points"
          :data-testid="`points-${agent.name}`"
          :title="points.text"
          >{{ points.count }}</span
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
    <div v-if="agent.forceStart && !starting" ref="block" class="force">
      <template v-if="asking">
        <p :data-testid="`start-question-${agent.name}`">{{ agent.forceStart.question }}</p>
        <button type="button" :data-testid="`start-confirm-${agent.name}`" @click="start">
          Start
        </button>
        <button ref="cancel" type="button" @click="ask(false)">Cancel</button>
      </template>
      <button
        v-else
        ref="offer"
        type="button"
        :data-testid="`start-${agent.name}`"
        :aria-label="`Start ${agent.name} now`"
        @click="ask(true)"
      >
        Start now…
      </button>
    </div>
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
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 8px 4px 34px;
}
.force p {
  flex-basis: 100%;
  margin: 0;
  font-size: var(--fs);
  overflow-wrap: anywhere;
}
.force button {
  padding: 2px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
  font-size: var(--fs);
}
.force button:hover {
  background: var(--hover);
}
.force button:focus-visible {
  outline: 2px solid var(--focus);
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
.points,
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
