<script setup lang="ts">
import { computed, ref } from 'vue';
import ActionLine from './ActionLine.vue';
import FoldLine from './FoldLine.vue';
import { useFold } from './folds.ts';
import { imageUrl } from './images.ts';
import ItemTime from './ItemTime.vue';
import JobEvents from './JobEvents.vue';
import ReplyLine from './ReplyLine.vue';
import { type Received, timeOf, type ViewItem } from './thread.ts';
import { spoken, times } from './times.ts';
import Markdown from './Markdown.vue';
import WorkBlock from './WorkBlock.vue';
import type { Ask, ToolCall } from './tools.ts';

const props = defineProps<{
  item: ViewItem;
  waiting: (tool: ToolCall) => Ask | boolean | undefined;
  cut?: ((tool: ToolCall) => boolean) | undefined;
  receivedOf?:
    | ((line: { id: string; received?: Received | undefined }) => Received | undefined)
    | undefined;
  // The thread ends with it: its age stays shown.
  last?: boolean;
}>();
const at = computed(() => timeOf(props.item));
// The stamp is made only when asked: a long thread pays nothing for it.
const over = ref(false);
const focused = ref(false);
function focusIn(event: FocusEvent): void {
  focused.value = (event.target as Element).matches(':focus-visible');
}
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
  <li
    class="row"
    :class="item.kind"
    :data-testid="`item-${item.kind}`"
    @mouseenter="over = true"
    @mouseleave="over = false"
    @focusin="focusIn"
    @focusout="focused = false"
  >
    <template v-if="item.kind === 'message'">
      <div :class="item.role === 'user' ? 'bubble' : 'answer'">
        <div
          v-if="item.text && item.role === 'user'"
          class="text"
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
        <div v-if="item.images" class="images" data-testid="message-images">
          <img
            v-for="(image, index) in item.images"
            :key="index"
            :src="imageUrl(image)"
            alt="attached image"
          />
        </div>
        <div v-if="item.words" class="during" data-testid="message-sending">{{ item.words }}</div>
        <div v-if="item.during" class="during" data-testid="read-during">Read during this turn</div>
      </div>
    </template>
    <WorkBlock v-else-if="item.kind === 'work'" :work="item" :waiting="waiting" :cut="cut" />
    <div v-else-if="item.kind === 'context'" data-testid="context">
      <FoldLine icon="event" chevron :open="contextOpen" v-bind="contextLine">
        <span class="text">{{ contextLabel(item.lines) }}</span>
      </FoldLine>
      <ul v-if="contextOpen" class="detail">
        <li v-for="(line, index) in item.lines" :key="index">{{ line }}</li>
      </ul>
    </div>
    <template v-else-if="item.kind === 'event'">
      <FoldLine
        icon="event"
        :still="!got"
        :got="Boolean(got)"
        v-bind="got ? eventLine : {}"
        data-testid="event"
      >
        <span class="text">{{ item.text }}</span>
      </FoldLine>
      <div v-if="got && eventOpen" class="detail">
        <pre data-testid="received-text">{{ got.text }}</pre>
      </div>
    </template>
    <ReplyLine v-else-if="item.kind === 'reply'" :item="item" :received="received(item)" />
    <template v-else-if="item.kind === 'action'">
      <div v-if="item.line.message" class="bubble asked">
        <div class="text" data-role="user" data-testid="message">{{ item.line.message }}</div>
      </div>
      <ActionLine :item="item" />
    </template>
    <JobEvents v-else-if="item.kind === 'job'" :item="item" :received-of="received" />
    <p v-else-if="item.kind === 'notice'" role="alert">{{ item.text }}</p>
    <template v-if="at !== null">
      <span class="said-at">{{ spoken(at) }}</span>
      <ItemTime v-if="over || focused || times.shown" :at="at" />
      <ItemTime v-if="last" :at="at" under />
    </template>
  </li>
</template>

<style scoped src="./line.css"></style>
<style scoped>
.row {
  position: relative;
  min-width: 0;
  list-style: none;
}
.said-at {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  user-select: none;
}
.bubble {
  padding: 12px 16px;
  border-radius: 12px;
  background: var(--bubble, var(--selected));
}
.bubble,
.answer {
  font-size: 17px;
}
.answer {
  padding: 2px 0;
}
.asked {
  margin-bottom: 8px;
}
.during {
  margin-top: 2px;
  font-size: var(--fs);
  color: var(--muted);
}
.text.markdown,
.bubble .text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.text + .images {
  margin-top: 6px;
}
.images img {
  max-width: 160px;
  max-height: 120px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
}
.markdown :deep(p) {
  margin: 0.2rem 0;
}
.markdown :deep(> :first-child) {
  margin-top: 0;
}
.markdown :deep(> :last-child) {
  margin-bottom: 0;
}
.markdown :deep(ul),
.markdown :deep(ol) {
  margin: 0.2rem 0;
  white-space: normal;
}
.markdown :deep(pre) {
  overflow: auto;
  font-family: var(--mono);
  font-size: var(--fs);
  background: var(--card, var(--panel-2));
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 8px;
}
.markdown :deep(code) {
  font-family: var(--mono);
}
.text.streaming::after {
  content: '▍';
  color: var(--accent);
}
ul.detail {
  list-style: none;
  font-family: var(--mono);
  font-size: var(--fs);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
[role='alert'] {
  margin: 0;
  color: var(--danger);
}
</style>
