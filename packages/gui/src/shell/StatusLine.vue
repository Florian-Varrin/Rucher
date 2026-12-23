<script setup lang="ts">
import { computed } from 'vue';
import { contextOf } from '../chat/activity.ts';
import { contextText } from '../desk/context.ts';
import type { Desk } from '../desk/store.ts';
import type { TreeSession } from '../tree/tree.ts';
import { vimStore } from '../ui/vim.ts';

const props = defineProps<{
  desk: Desk;
  session: TreeSession;
}>();
const state = props.desk.state;

const run = computed(
  () =>
    props.session.view?.runTag ??
    state.sessions.find((item) => item.id === props.session.id)?.runTag,
);
const context = computed(() => {
  const gauge = contextOf(state, props.session.id, null);
  return gauge ? contextText(gauge) : null;
});
</script>

<template>
  <p class="status" data-testid="status-line">
    <span v-if="vimStore.on && vimStore.mode" class="vim" data-testid="vim-mode">{{
      vimStore.mode.toUpperCase()
    }}</span>
    <span v-if="run" class="run">{{ run }}</span>
    <span v-if="context">{{ context }}</span>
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
