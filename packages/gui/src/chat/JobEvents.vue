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

// Most events are never sent: the mark follows the last one that is.
const marked = computed(() => events.value.findLast((event) => event.got || event.pending)?.got);
</script>

<template>
  <div class="events" data-testid="job-events" :data-count="events.length">
    <FoldLine icon="event" :got="Boolean(marked)" v-bind="line">
      <span class="text"
        ><template v-if="item.line.title"
          ><span class="strong">{{ item.line.title }}</span> · </template
        >{{ item.line.text }}</span
      >
    </FoldLine>
    <div v-if="open" class="detail" data-testid="line-detail">
      <div v-for="event in events" :key="event.id" class="event">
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
</style>
