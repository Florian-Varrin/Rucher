<script setup lang="ts">
import { computed } from 'vue';
import { useFold } from './folds.ts';
import { imageUrl } from './images.ts';
import JobEvents from './JobEvents.vue';
import ReplyLine from './ReplyLine.vue';
import type { Received, ViewItem } from './thread.ts';
import Markdown from './Markdown.vue';
import WorkBlock from './WorkBlock.vue';
import type { ToolCall } from './tools.ts';

const props = defineProps<{
  item: ViewItem;
  label: string;
  waiting: (tool: ToolCall) => boolean;
  receivedOf?:
    | ((line: { id: string; received?: Received | undefined }) => Received | undefined)
    | undefined;
}>();
const received = (line: { id: string; received?: Received | undefined }) =>
  props.receivedOf ? props.receivedOf(line) : line.received;
const got = computed(() => (props.item.kind === 'event' ? received(props.item) : undefined));
const { open: contextOpen, line: contextLine } = useFold('context', () =>
  props.item.kind === 'context' ? [props.item.ref ?? props.item.id] : [],
);
const { open: eventOpen, line: eventLine } = useFold('event', () =>
  props.item.kind === 'event' ? [props.item.id] : [],
);

function contextLabel(lines: string[]): string {
  return `Context added by Rucher · ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`;
}
</script>

<template>
  <li class="row" :class="item.kind" :data-testid="`item-${item.kind}`">
    <span class="gutter" :title="label.length > 1 ? label : undefined">{{ label }}</span>
    <div class="body">
      <template v-if="item.kind === 'message'">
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
      <WorkBlock v-else-if="item.kind === 'work'" :work="item" :waiting="waiting" />
      <details
        v-else-if="item.kind === 'context'"
        class="context"
        :open="contextOpen"
        data-testid="context"
      >
        <summary v-bind="contextLine">{{ contextLabel(item.lines) }}</summary>
        <ul>
          <li v-for="(line, index) in item.lines" :key="index">{{ line }}</li>
        </ul>
      </details>
      <template v-else-if="item.kind === 'event'">
        <button
          v-if="got"
          type="button"
          class="event-line unfold"
          v-bind="eventLine"
          data-testid="event"
        >
          {{ item.text }} {{ eventOpen ? '▾' : '▸' }}
        </button>
        <p v-else class="event-line" data-testid="event">{{ item.text }}</p>
        <pre v-if="got && eventOpen" class="received" data-testid="received-text">{{
          got.text
        }}</pre>
      </template>
      <ReplyLine v-else-if="item.kind === 'reply'" :item="item" :received="received(item)" />
      <JobEvents v-else-if="item.kind === 'events'" :item="item" :received-of="received" />
      <p v-else-if="item.kind === 'notice'" role="alert">{{ item.text }}</p>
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
  font-size: var(--fs);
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
.context {
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
}
.context summary {
  cursor: pointer;
  width: fit-content;
}
.context summary:focus {
  outline: 2px solid var(--focus);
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
.unfold {
  all: unset;
  cursor: pointer;
  font-size: var(--fs-s);
  color: var(--muted);
}
.unfold:focus {
  outline: 2px solid var(--focus);
}
.received {
  margin: 4px 0 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--panel-2);
  font-family: var(--mono);
  font-size: var(--fs-s);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
[role='alert'] {
  margin: 0;
  color: var(--danger, #f87171);
}
</style>
