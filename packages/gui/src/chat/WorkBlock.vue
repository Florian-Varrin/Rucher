<script setup lang="ts">
import { computed } from 'vue';
import FoldLine from './FoldLine.vue';
import { useFold } from './folds.ts';
import { thoughtLabel, type WorkItem } from './thread.ts';
import ToolGroup from './ToolGroup.vue';
import type { Ask, ToolCall } from './tools.ts';

const props = defineProps<{
  work: WorkItem;
  waiting: (tool: ToolCall) => Ask | boolean | undefined;
  cut?: ((tool: ToolCall) => boolean) | undefined;
}>();
const label = computed(() => thoughtLabel(props.work.thoughts));
const { open, line } = useFold('thought', () => props.work.refs);
</script>

<template>
  <div class="work" data-testid="work">
    <div v-if="work.thoughts.length > 0" class="thought" data-testid="thought">
      <FoldLine icon="thought" chevron :open="open" v-bind="line" data-testid="thought-summary">
        <span class="text">{{ label }}</span>
      </FoldLine>
      <div v-if="open" class="detail">
        <p v-for="(thought, index) in work.thoughts" :key="index">{{ thought.text }}</p>
      </div>
    </div>
    <ToolGroup v-if="work.tools.length > 0" :tools="work.tools" :waiting="waiting" :cut="cut" />
  </div>
</template>

<style scoped src="./line.css"></style>
<style scoped>
.work {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.detail p {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
