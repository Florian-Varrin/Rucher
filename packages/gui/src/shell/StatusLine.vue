<script setup lang="ts">
import { computed } from 'vue';
import { contextOf, targetRuns } from '../chat/activity.ts';
import { contextGauge, contextText } from '../desk/context.ts';
import type { Desk } from '../desk/store.ts';
import { formatTokens } from '../launch/launch.ts';
import { runningAgents, type TreeSession } from '../tree/tree.ts';
import { vimStore } from '../ui/vim.ts';

const props = defineProps<{
  desk: Desk;
  session: TreeSession;
  messagesOnly?: boolean | undefined;
  canCompact?: boolean | undefined;
}>();
const emit = defineEmits<{ palette: []; compact: [] }>();
const state = props.desk.state;

const told = computed(
  () => props.session.view ?? state.sessions.find((item) => item.id === props.session.id),
);
const machine = computed(() => (state.connection === 'open' ? state.snapshot?.machine : undefined));
const run = computed(() => told.value?.runLabel ?? told.value?.runTag);
const running = computed(() => runningAgents(props.session).length);
const context = computed(() => {
  const gauge = contextOf(state, props.session.id, null);
  if (!gauge) {
    const tokens = told.value?.contextTokens;
    return tokens == null ? null : { text: `ctx ${formatTokens(tokens)}`, warning: null };
  }
  const idle = !targetRuns(state, props.session.id, null);
  return { text: contextText(gauge), warning: contextGauge(gauge, idle).warning };
});
</script>

<template>
  <p class="status" data-testid="status-line">
    <span v-if="vimStore.on && vimStore.mode" class="vim" data-testid="vim-mode">{{
      vimStore.mode.toUpperCase()
    }}</span>
    <span v-if="run" class="run" :title="told?.runTag ?? undefined" data-testid="status-run">{{
      run
    }}</span>
    <button
      v-if="context?.warning && canCompact"
      type="button"
      class="warn"
      :title="context.warning"
      data-testid="status-context"
      @click="emit('compact')"
    >
      {{ context.text }}
    </button>
    <span
      v-else-if="context"
      :class="{ warn: context.warning }"
      :title="context.warning ?? undefined"
      data-testid="status-context"
      >{{ context.text }}</span
    >
    <span>
      {{ running }} running ·
      <span :class="{ waits: session.waiting > 0 }">{{ session.waiting }} waiting</span>
    </span>
    <span v-if="machine?.text" class="warn" role="status" data-testid="status-machine">{{
      machine.text
    }}</span>
    <span
      v-if="machine?.warning"
      class="run"
      data-testid="status-machine-warning"
      :title="machine.warning"
      >{{ machine.warning }}</span
    >
    <span v-if="messagesOnly" class="run" data-testid="status-stream">messages only</span>
    <button
      type="button"
      class="palette"
      aria-label="Command palette"
      title="Command palette"
      data-testid="status-palette"
      @click="emit('palette')"
    >
      Ctrl+K
    </button>
  </p>
</template>

<style scoped>
.status {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 18px;
  width: 100%;
  max-width: var(--column);
  box-sizing: border-box;
  margin: 0 auto;
  padding: 0 calc(var(--column-pad) + 4px) 14px;
  font-size: var(--fs);
  color: var(--muted);
}
button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
}
button:hover {
  color: var(--fg-strong);
}
.palette {
  margin-left: auto;
}
.vim,
.run {
  color: var(--fg-2);
}
.vim {
  font-weight: 500;
}
.warn,
button.warn,
.waits {
  color: var(--accent);
}
</style>
