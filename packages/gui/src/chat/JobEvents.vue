<script setup lang="ts">
import { computed } from 'vue';
import FoldLine from './FoldLine.vue';
import { useFold } from './folds.ts';
import type { JobItem, Received } from './thread.ts';

const props = defineProps<{
  item: JobItem;
  receivedOf: (line: { id: string; received?: Received | undefined }) => Received | undefined;
}>();
const { open, line } = useFold('job', () => [props.item.id]);
const events = computed(() =>
  props.item.line.events.map((event) => ({ ...event, got: props.receivedOf(event) })),
);
// A report reads by its file name; the text the session received keeps the path.
const named = (text: string) => text.replace(/(^| · )report .*[\\/]/, '$1report ');

const block = computed(() => props.item.line.block);
const told = computed(() => events.value.filter((event) => event.got || event.pending));
const listed = computed(() => (block.value ? told.value : events.value));

// Most events are never sent: the mark follows the last one that is.
const marked = computed(() => events.value.findLast((event) => event.got || event.pending)?.got);
</script>

<template>
  <!-- A block says its own changes, once each: the thread does not read them out. -->
  <div
    class="events"
    data-testid="job-events"
    :data-count="events.length"
    :aria-live="block ? 'off' : undefined"
  >
    <FoldLine icon="event" :got="Boolean(marked)" v-bind="line">
      <span class="text" :class="{ one: block }" :title="block?.head"
        ><template v-if="item.line.title"
          ><span class="strong">{{ item.line.title }}</span> · </template
        >{{ block?.head ?? item.line.text }}</span
      >
    </FoldLine>
    <span v-if="block" class="said" role="status" data-testid="job-said"
      >{{ item.line.title }}: {{ block.head }}</span
    >
    <div v-if="open" class="detail" data-testid="line-detail">
      <template v-if="block">
        <p v-if="block.earlier" class="label">{{ block.earlier }}</p>
        <section v-for="group in block.groups" :key="group.key" :aria-label="group.title">
          <h4>{{ group.title }}</h4>
          <ul>
            <li v-for="move in group.lines" :key="move.id">{{ move.text }}</li>
          </ul>
        </section>
        <p v-if="block.summary" data-testid="job-summary">{{ block.summary }}</p>
      </template>
      <div v-for="event in listed" :key="event.id" class="event">
        <span>{{ event.agent }} · {{ named(event.text) }}</span>
        <template v-if="event.got">
          <span class="label">Exact text received by the session</span>
          <pre data-testid="received-text">{{ event.got.text }}</pre>
        </template>
        <span v-else-if="event.pending" class="label">
          Not received by the session yet. It goes with your next message.
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped src="./line.css"></style>
<style scoped>
.detail .event {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
/* One line, so that an update moves nothing around it. */
.text.one {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.said {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  user-select: none;
}
h4 {
  margin: 0 0 2px;
  font-size: inherit;
  font-weight: 500;
  color: var(--fg);
}
ul {
  margin: 0;
  padding-left: 18px;
  overflow-wrap: anywhere;
}
p {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
