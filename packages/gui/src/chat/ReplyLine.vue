<script setup lang="ts">
import { computed } from 'vue';
import FoldLine from './FoldLine.vue';
import { useFold } from './folds.ts';
import type { Received, ReplyItem } from './thread.ts';
import { lineParts, replyParts } from './tools.ts';

const props = defineProps<{ item: ReplyItem; received?: Received | undefined }>();
const { open, line } = useFold('reply', () => [props.item.id]);
const parts = computed(() => replyParts(props.item.line));
const state = computed(() => {
  const { state } = props.item.line;
  return state === 'failed' ? 'failed' : state === 'passed-on' ? 'passed on' : null;
});
</script>

<template>
  <div class="reply" data-testid="reply-line" :data-state="item.line.state">
    <FoldLine icon="reply" :got="Boolean(received)" v-bind="line">
      <span class="text"
        ><span class="strong"
          ><template v-for="(part, index) in lineParts(parts.answer)" :key="index"
            ><code v-if="part.code">{{ part.text }}</code
            ><template v-else>{{ part.text }}</template></template
          ></span
        ><template v-for="(part, index) in lineParts(parts.rest)" :key="index"
          ><code v-if="part.code">{{ part.text }}</code
          ><template v-else>{{ part.text }}</template></template
        ></span
      >
      <span v-if="state" class="state" :class="item.line.state">{{ state }}</span>
    </FoldLine>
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
<style scoped>
.state.failed {
  color: var(--danger);
}
</style>
