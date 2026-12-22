<script setup lang="ts">
import { computed } from 'vue';
import { folds, toggleInPlace } from './folds.ts';
import { thoughtLabel, type WorkItem } from './thread.ts';
import ToolGroup from './ToolGroup.vue';
import type { ToolCall } from './tools.ts';

const props = defineProps<{ work: WorkItem; waiting: (tool: ToolCall) => boolean }>();
const label = computed(() => thoughtLabel(props.work.thoughts));
</script>

<template>
  <div class="work" data-testid="work">
    <details
      v-if="work.thoughts.length > 0"
      class="thought"
      :open="folds.open.thoughts"
      data-testid="thought"
    >
      <summary
        data-testid="thought-summary"
        @click.prevent="toggleInPlace('thoughts', $event.currentTarget as Element)"
      >
        {{ label }}
      </summary>
      <p v-for="(thought, index) in work.thoughts" :key="index">{{ thought.text }}</p>
    </details>
    <ToolGroup v-if="work.tools.length > 0" :tools="work.tools" :waiting="waiting" />
  </div>
</template>

<style scoped>
.work {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.thought {
  font-size: 0.85rem;
  color: var(--muted, #9c9c96);
}
.thought summary {
  cursor: pointer;
  width: fit-content;
}
.thought summary:focus-visible {
  outline: 2px solid var(--accent, #f59e0b);
}
.thought p {
  white-space: pre-wrap;
  border-left: 2px solid var(--border, #2c2e34);
  margin: 0.3rem 0 0;
  padding-left: 0.6rem;
  font-style: italic;
}
</style>
