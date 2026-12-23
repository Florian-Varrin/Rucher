<script setup lang="ts">
import { computed } from 'vue';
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
// Most events are never sent: the mark follows the last one that is.
const marked = computed(() => events.value.findLast((event) => event.got || event.pending)?.got);
</script>

<template>
  <div class="events" data-testid="job-events" :data-count="events.length">
    <button type="button" class="head" v-bind="line">
      <svg class="icon" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="3.5" />
      </svg>
      <span class="text"
        ><span v-if="item.line.title" class="job">{{ item.line.title }} · </span
        >{{ item.line.text }}</span
      >
      <span class="chevron" aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
      <svg
        v-if="marked"
        class="got"
        viewBox="0 0 18 18"
        role="img"
        aria-label="received by the session"
        data-testid="received-mark"
      >
        <path d="M9 3v7M6 7.5L9 10.5l3-3M3 11v3.5h12V11" />
      </svg>
    </button>
    <div v-if="open" class="detail" data-testid="line-detail">
      <div v-for="event in events" :key="event.id" class="event">
        <span>{{ event.agent }} · {{ event.text }}</span>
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
