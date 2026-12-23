<script setup lang="ts">
import { computed } from 'vue';
import { useFold } from './folds.ts';
import type { Received, ReplyItem } from './thread.ts';
import { lineParts } from './tools.ts';

const props = defineProps<{ item: ReplyItem; received?: Received | undefined }>();
const { open, line } = useFold('reply', () => [props.item.id]);
const state = computed(() => {
  const { state } = props.item.line;
  return state === 'failed' ? 'failed' : state === 'passed-on' ? 'passed on' : null;
});
</script>

<template>
  <div class="reply" data-testid="reply-line" :data-state="item.line.state">
    <button type="button" class="head" v-bind="line">
      <svg class="icon" viewBox="0 0 18 18" aria-hidden="true">
        <path d="M4 4v5h10M10.5 5.5L14 9l-3.5 3.5" />
      </svg>
      <span class="text"
        ><template v-for="(part, index) in lineParts(item.line.text)" :key="index"
          ><code v-if="part.code">{{ part.text }}</code
          ><template v-else>{{ part.text }}</template></template
        ></span
      >
      <span v-if="state" class="state" :class="item.line.state">{{ state }}</span>
      <span class="chevron" aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
      <svg
        v-if="received"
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
      <template v-if="item.line.sent">
        <span class="label">Sent</span>
        <pre>{{ item.line.sent }}</pre>
      </template>
      <template v-if="received">
        <span class="label">Exact text received by the session</span>
        <pre data-testid="received-text">{{ received.text }}</pre>
      </template>
      <span v-else class="label">
        Not received by the session yet. It goes with your next message.
      </span>
    </div>
  </div>
</template>

<style scoped src="./line.css"></style>
