<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  failureDetail,
  failureText,
  type ToolCall,
  toolActivity,
  toolDetail,
  toolLine,
  workSummary,
} from './tools.ts';

const props = defineProps<{ tools: ToolCall[]; waiting: (tool: ToolCall) => boolean }>();
const open = ref(false);

interface Line {
  tool: ToolCall;
  verb: string;
  target: string | null;
  mark: '' | '✗' | '⏸' | '…';
  failure: string | null;
  // What the line cuts: the full input and error, shown once the group is open.
  detail: string | null;
  error: string | null;
}

const lines = computed<Line[]>(() =>
  props.tools.map((tool) => {
    const { verb, target } = toolLine(tool);
    const waiting = tool.status === 'started' && props.waiting(tool);
    const failure = tool.status === 'failed' ? failureText(tool.output) : null;
    const detail = toolDetail(tool.input);
    const error = tool.status === 'failed' ? failureDetail(tool.output) : null;
    return {
      tool,
      verb,
      target,
      mark: tool.status === 'failed' ? '✗' : waiting ? '⏸' : tool.status === 'started' ? '…' : '',
      failure,
      detail: detail !== target ? detail : null,
      error: error !== failure ? error : null,
    };
  }),
);

// The group's line sums the calls up, and keeps what needs an eye: the call running, a failure, a
// pending gesture.
const summary = computed(() => workSummary(props.tools));
const running = computed(() => {
  const tool = props.tools.at(-1);
  return tool?.status === 'started' && !props.waiting(tool) ? toolActivity(tool) : null;
});
const failed = computed(() => lines.value.filter((line) => line.mark === '✗'));
const waitingLine = computed(() => lines.value.find((line) => line.mark === '⏸'));
const opens = computed(
  () =>
    props.tools.length > 1 ||
    lines.value.some((line) => line.detail !== null || line.error !== null),
);
</script>

<template>
  <div class="tools" data-testid="tool-group" :data-count="tools.length">
    <button
      type="button"
      class="head"
      :aria-expanded="opens ? open : undefined"
      :aria-label="`${tools.length} tool calls: ${summary}`"
      data-testid="tool-group-toggle"
      :disabled="!opens"
      @click="open = !open"
    >
      <span class="chevron" aria-hidden="true">{{ opens ? (open ? '▾' : '▸') : '·' }}</span>
      <span class="summary" data-testid="tool-group-summary">{{ summary }}</span>
      <span v-if="running" class="pending" data-testid="tool-group-running">· {{ running }} …</span>
      <span v-if="failed.length > 0" class="failed" data-testid="tool-group-failed"
        >✗
        {{
          failed.length === 1 && failed[0]!.failure ? failed[0]!.failure : `${failed.length} failed`
        }}</span
      >
      <span v-if="waitingLine" class="waiting" data-testid="tool-group-waiting"
        >⏸ waiting for your permission</span
      >
    </button>
    <ul v-if="open && opens" data-testid="tool-group-calls">
      <li v-for="line in lines" :key="line.tool.id" :data-status="line.tool.status">
        <div class="call">
          <span class="verb">{{ line.verb }}</span>
          <code v-if="line.target">{{ line.target }}</code>
          <span v-if="line.mark === '✗'" class="failed">✗ {{ line.failure ?? 'failed' }}</span>
          <span v-else-if="line.mark === '⏸'" class="waiting">⏸</span>
          <span v-else-if="line.mark === '…'" class="pending">…</span>
        </div>
        <pre v-if="line.detail" data-testid="tool-detail">{{ line.detail }}</pre>
        <pre v-if="line.error" class="failed" data-testid="tool-error">{{ line.error }}</pre>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.tools {
  font-size: 0.85rem;
  color: var(--muted, #9c9c96);
}
.head {
  all: unset;
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  width: 100%;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
}
.head:disabled {
  cursor: default;
}
.head:focus-visible {
  outline: 2px solid var(--accent);
}
.chevron {
  width: 0.8em;
}
code {
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
}
.summary {
  flex: none;
}
.pending {
  overflow: hidden;
  text-overflow: ellipsis;
}
.failed {
  color: var(--danger, #f87171);
}
.waiting {
  color: var(--accent, #f59e0b);
}
ul {
  list-style: none;
  margin: 0.2rem 0 0 1.2rem;
  padding: 0;
}
li + li {
  margin-top: 0.15rem;
}
.call {
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  white-space: nowrap;
}
pre {
  margin: 0.1rem 0 0.2rem 1rem;
  font-family: var(--mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 16rem;
  overflow-y: auto;
}
</style>
