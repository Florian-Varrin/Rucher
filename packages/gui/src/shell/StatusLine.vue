<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { contextOf } from '../chat/activity.ts';
import { contextText } from '../desk/context.ts';
import type { Desk } from '../desk/store.ts';
import type { TreeSession } from '../tree/tree.ts';
import { vimStore } from '../ui/vim.ts';

const props = defineProps<{
  desk: Desk;
  session: TreeSession;
  workspace: string | null;
  // Whether a composer shows, the only field whose vim mode is known here.
  composing: boolean;
}>();
const state = props.desk.state;

const agent = computed(() => {
  const name = state.selected?.agent;
  return name ? props.session.view?.agents.find((item) => item.name === name) : undefined;
});
const run = computed(() =>
  agent.value
    ? agent.value.runTag
    : (props.session.view?.runTag ??
      state.sessions.find((item) => item.id === props.session.id)?.runTag),
);
const context = computed(() => {
  const gauge = contextOf(state, props.session.id, agent.value?.name ?? null);
  return gauge ? contextText(gauge) : null;
});

const autonomy = ref<string | null>(null);
watch(
  () => [state.connection, props.workspace] as const,
  async ([connection, workspace]) => {
    if (connection !== 'open') return;
    try {
      const value = (await props.desk.showConfig(workspace)).values['autonomy'];
      if (workspace === props.workspace) autonomy.value = typeof value === 'string' ? value : null;
    } catch {
      autonomy.value = null;
    }
  },
  { immediate: true },
);
</script>

<template>
  <p class="status" data-testid="status-line">
    <span v-if="composing && vimStore.on" class="vim" data-testid="vim-mode">{{
      vimStore.mode.toUpperCase()
    }}</span>
    <span v-if="run" class="run">{{ run }}</span>
    <span v-if="context">{{ context }}</span>
    <span v-if="autonomy">autonomy: {{ autonomy }}</span>
    <span>
      {{ session.view?.running.length ?? 0 }} running ·
      <span :class="{ waits: session.waiting > 0 }">{{ session.waiting }} waiting</span>
    </span>
  </p>
</template>

<style scoped>
.status {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 18px;
  margin: 0;
  padding: 4px 14px 8px;
  font-size: var(--fs);
  color: var(--muted);
}
.vim,
.run {
  color: var(--fg-2);
}
.vim {
  font-weight: 500;
}
.waits {
  color: var(--accent);
}
</style>
