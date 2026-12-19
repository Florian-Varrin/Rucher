<script setup lang="ts">
import { formatDuration, type StreamMode, type ThreadItem } from './thread.ts';
import Markdown from './Markdown.vue';
import ToolGroup from './ToolGroup.vue';
import type { ToolCall } from './tools.ts';

defineProps<{
  item: ThreadItem;
  mode: StreamMode;
  waiting: (tool: ToolCall) => boolean;
}>();

function reasoningLabel(durationMs: number | null): string {
  const duration = formatDuration(durationMs);
  return duration ? `Reasoning · ${duration}` : 'Reasoning';
}

function contextLabel(lines: string[]): string {
  return `Context for the main · ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`;
}
</script>

<template>
  <li :class="item.kind" :data-testid="`item-${item.kind}`">
    <template v-if="item.kind === 'message'">
      <details v-if="item.reasoning && mode === 'full'" class="reasoning" data-testid="reasoning">
        <summary>{{ reasoningLabel(item.reasoning.durationMs) }}</summary>
        <p>{{ item.reasoning.text }}</p>
      </details>
      <div
        v-if="item.text && item.role === 'user'"
        class="bubble user"
        :class="{ streaming: item.streaming }"
        data-role="user"
        data-testid="message"
      >
        {{ item.text }}
      </div>
      <Markdown
        v-else-if="item.text"
        class="bubble markdown"
        :class="{ streaming: item.streaming }"
        data-role="assistant"
        data-testid="message"
        :text="item.text"
      />
    </template>
    <ToolGroup v-else-if="item.kind === 'tools'" :tools="item.tools" :waiting="waiting" />
    <details v-else-if="item.kind === 'context'" class="context" data-testid="context">
      <summary>{{ contextLabel(item.lines) }}</summary>
      <ul>
        <li v-for="(line, index) in item.lines" :key="index">{{ line }}</li>
      </ul>
    </details>
    <p v-else-if="item.kind === 'event'" class="event-line" data-testid="event">{{ item.text }}</p>
    <p v-else role="alert">{{ item.text }}</p>
  </li>
</template>

<style scoped>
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
.markdown :deep(p) {
  margin: 0.2rem 0;
}
.markdown :deep(pre) {
  overflow: auto;
  font-family: var(--mono);
  font-size: 0.85rem;
}
.markdown :deep(code) {
  font-family: var(--mono);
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
.event-line {
  margin: 0;
  font-size: 0.8rem;
  color: var(--muted);
  text-align: center;
  overflow-wrap: anywhere;
}
</style>
