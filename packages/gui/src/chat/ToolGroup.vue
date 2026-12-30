<script setup lang="ts">
import { computed, inject } from 'vue';
import FoldLine from './FoldLine.vue';
import { useFold } from './folds.ts';
import ToolRow from './ToolRow.vue';
import { type Ask, SAID_BELOW, type ToolCall, toolState, toolSummary } from './tools.ts';

const props = defineProps<{
  tools: ToolCall[];
  waiting: (tool: ToolCall) => Ask | boolean | undefined;
  // No result, and none can come.
  cut?: ((tool: ToolCall) => boolean) | undefined;
}>();
const { open, line } = useFold('tool', () => props.tools.map((tool) => tool.id));

const calls = computed(() =>
  props.tools.map((tool) => {
    const held = props.waiting(tool);
    return {
      tool,
      state: toolState(tool, Boolean(held), props.cut?.(tool) === true),
      ask: typeof held === 'object' ? held : undefined,
    };
  }),
);
const saidBelow = inject(SAID_BELOW, () => false);
const summary = computed(() => toolSummary(calls.value, saidBelow()));
</script>

<template>
  <div class="tools" data-testid="tool-group" :data-count="tools.length">
    <FoldLine icon="tools" chevron :open="open" v-bind="line" data-testid="tool-group-toggle">
      <span class="line">
        <span v-if="summary.first" class="summary" data-testid="tool-group-summary"
          ><span class="strong">{{ summary.first }}</span
          >{{ summary.rest }}</span
        >
        <span
          v-for="status in summary.statuses"
          :key="status.state"
          class="status"
          :class="status.state"
          :data-testid="`tool-group-${status.state}`"
          >{{ status.text }}</span
        >
      </span>
    </FoldLine>
    <ul v-if="open" class="detail" data-testid="tool-group-calls">
      <li v-for="call in calls" :key="call.tool.id" :data-status="call.tool.status">
        <ToolRow :tool="call.tool" :state="call.state" :ask="call.ask" />
      </li>
    </ul>
  </div>
</template>

<style scoped src="./line.css"></style>
<style scoped>
.line {
  flex: 1;
  display: flex;
  gap: 10px;
  min-width: 0;
  white-space: nowrap;
}
.line > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* What still needs an eye is cut last. */
.summary {
  flex: 0 1000 auto;
}
.status {
  flex: 0 1 auto;
}
.summary ~ .status {
  max-width: 55%;
}
.status.failed {
  color: var(--danger);
}
.status.waiting {
  color: var(--accent);
}
/* What is asked is read whole: it is said nowhere else in the thread. */
.line:has(.waiting) {
  flex-wrap: wrap;
}
.line > .status.waiting {
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
ul {
  list-style: none;
}
</style>
