<script setup lang="ts">
import { inject } from 'vue';
import FoldLine from './FoldLine.vue';
import { type ActionItem, OPEN_AGENT } from './thread.ts';

defineProps<{ item: ActionItem }>();
const openAgent = inject(OPEN_AGENT, () => undefined);
</script>

<template>
  <FoldLine icon="event" still data-testid="action-line">
    <span class="text" :class="{ failed: item.line.failed }"
      >{{ item.line.text }}{{ ' '
      }}<template v-for="(agent, index) in item.line.agents" :key="agent.name"
        ><template v-if="index">, </template
        ><button
          v-if="agent.known"
          type="button"
          class="agent"
          :title="`Open ${agent.name}`"
          @click="openAgent(agent.name)"
        >
          {{ agent.name }}</button
        ><span v-else>{{ agent.name }}</span></template
      ><template v-if="item.line.reason">: {{ item.line.reason }}</template></span
    >
  </FoldLine>
</template>

<style scoped src="./line.css"></style>
<style scoped>
.agent {
  all: unset;
  cursor: pointer;
  color: var(--fg);
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.agent:focus-visible {
  outline: 2px solid var(--focus);
  border-radius: 3px;
}
.failed {
  color: var(--danger);
}
</style>
