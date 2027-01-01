<script setup lang="ts">
import { computed } from 'vue';
import { useFold } from './folds.ts';
import {
  type Ask,
  failureDetail,
  failureText,
  rawText,
  shortArgs,
  type ToolCall,
  type ToolState,
  toolLabel,
  visible,
} from './tools.ts';

const props = defineProps<{ tool: ToolCall; state: ToolState; ask?: Ask | undefined }>();
const { open, line } = useFold('call', () => [props.tool.id]);

const failure = computed(() => (props.state === 'failed' ? failureText(props.tool.output) : null));
const raw = computed(() => rawText(props.tool.raw));
const error = computed(() => {
  const whole = props.state === 'failed' ? failureDetail(props.tool.output) : null;
  return whole !== failure.value ? whole : null;
});
const opens = computed(() => raw.value !== null || error.value !== null);
const args = computed(() => shortArgs(props.tool));
</script>

<template>
  <component
    :is="opens ? 'button' : 'div'"
    :type="opens ? 'button' : undefined"
    class="call"
    v-bind="opens ? line : {}"
    data-testid="tool-line"
  >
    <span class="name">{{ toolLabel(tool.name) }}</span>
    <span v-if="args" class="args" :title="visible(tool.args!)">{{ args }}</span>
    <span v-if="state === 'failed'" class="failed">✗ {{ failure ?? 'failed' }}</span>
    <span v-else-if="state === 'waiting'" class="waiting"
      >{{ ask?.question ? '❓' : '🔐' }} waiting for your
      {{ ask?.question ? 'answer' : 'permission' }}</span
    >
    <span v-else-if="state === 'running'">…</span>
    <span v-else-if="state === 'cut'">not finished</span>
  </component>
  <template v-if="open && opens">
    <pre v-if="raw" data-testid="tool-detail">{{ raw }}</pre>
    <pre v-if="error" class="failed" data-testid="tool-error">{{ error }}</pre>
  </template>
</template>

<style scoped>
.call {
  all: unset;
  display: flex;
  gap: 2ch;
  width: 100%;
  font-family: var(--mono);
  font-size: var(--fs);
  white-space: nowrap;
  overflow: hidden;
}
button.call {
  cursor: pointer;
}
button.call:hover {
  color: var(--fg-strong);
}
.call:focus {
  outline: 2px solid var(--focus);
}
.name {
  flex: none;
}
.args {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.failed {
  color: var(--danger);
}
.waiting {
  color: var(--accent);
}
pre {
  margin: 4px 0 4px 2ch;
  max-height: 16rem;
  overflow-y: auto;
  font-family: var(--mono);
  font-size: var(--fs-s);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
