<script setup lang="ts">
import { imageUrl } from './images.ts';
import { formatDuration, type StreamMode, type ThreadItem } from './thread.ts';
import Markdown from './Markdown.vue';
import ToolGroup from './ToolGroup.vue';
import type { ToolCall } from './tools.ts';

defineProps<{
  item: ThreadItem;
  mode: StreamMode;
  label: string;
  waiting: (tool: ToolCall) => boolean;
}>();
const emit = defineEmits<{ agent: [name: string] }>();

function reasoningLabel(durationMs: number | null): string {
  const duration = formatDuration(durationMs);
  return duration ? `Reasoning · ${duration}` : 'Reasoning';
}

function contextLabel(lines: string[]): string {
  return `Context for the main · ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`;
}
</script>

<template>
  <li class="row" :class="item.kind" :data-testid="`item-${item.kind}`">
    <span class="gutter">{{ label }}</span>
    <div class="body">
      <template v-if="item.kind === 'message'">
        <details v-if="item.reasoning && mode === 'full'" class="reasoning" data-testid="reasoning">
          <summary>{{ reasoningLabel(item.reasoning.durationMs) }}</summary>
          <p>{{ item.reasoning.text }}</p>
        </details>
        <div v-if="item.images" class="images" data-testid="message-images">
          <img
            v-for="(image, index) in item.images"
            :key="index"
            :src="imageUrl(image)"
            alt="attached image"
          />
        </div>
        <div
          v-if="item.text && item.role === 'user'"
          class="text user"
          :class="{ streaming: item.streaming }"
          data-role="user"
          data-testid="message"
        >
          {{ item.text }}
        </div>
        <Markdown
          v-else-if="item.text"
          class="text markdown"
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
      <p v-else-if="item.kind === 'event'" class="event-line" data-testid="event">
        {{ item.text }}
      </p>
      <button
        v-else-if="item.kind === 'agent'"
        type="button"
        class="event-line agent-line"
        :aria-label="`Open ${item.agent}: ${item.text}`"
        @click="emit('agent', item.agent)"
      >
        {{ item.text }}
      </button>
      <p v-else role="alert">{{ item.text }}</p>
    </div>
  </li>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  column-gap: 14px;
  align-items: baseline;
}
.gutter {
  text-align: right;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.body {
  min-width: 0;
}
.message.user .gutter,
.message:has(.user) .gutter {
  color: var(--accent, #f59e0b);
}
.text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 4px;
}
.images img {
  max-width: 160px;
  max-height: 120px;
  border-radius: 4px;
  border: 1px solid var(--border, #2a2b30);
}
.text.user {
  color: var(--fg, #e6e6e3);
}
.markdown :deep(p) {
  margin: 0.2rem 0;
}
.markdown :deep(pre) {
  overflow: auto;
  font-family: var(--mono);
  font-size: var(--fs, 12px);
  background: var(--panel-2, #1c1d21);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 4px;
  padding: 6px 8px;
}
.markdown :deep(code) {
  font-family: var(--mono);
}
.text.streaming::after {
  content: '▍';
  color: var(--accent, #f59e0b);
}
.reasoning {
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  margin-bottom: 0.3rem;
}
.reasoning summary {
  cursor: pointer;
  width: fit-content;
}
.reasoning p {
  white-space: pre-wrap;
  border-left: 2px solid var(--border, #2c2e34);
  margin: 0.3rem 0 0;
  padding-left: 0.6rem;
  font-style: italic;
}
.context {
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
}
.context summary {
  cursor: pointer;
  width: fit-content;
}
.context ul {
  margin: 0.3rem 0 0;
  padding-left: 0.6rem;
  border-left: 2px solid var(--border, #2c2e34);
  list-style: none;
  font-family: var(--mono);
  white-space: pre-wrap;
}
.event-line {
  margin: 0;
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  overflow-wrap: anywhere;
}
.agent-line {
  all: unset;
  cursor: pointer;
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  overflow-wrap: anywhere;
}
.agent-line:hover {
  color: var(--fg-2, #c9c9c4);
}
.agent-line:focus-visible {
  outline: 2px solid var(--accent, #f59e0b);
}
.agent .gutter {
  color: var(--fg-2, #c9c9c4);
}
[role='alert'] {
  margin: 0;
  color: var(--danger, #f87171);
}
</style>
