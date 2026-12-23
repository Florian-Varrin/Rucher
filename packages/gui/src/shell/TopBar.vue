<script setup lang="ts">
import type { DeskState } from '../desk/store.ts';

defineProps<{ connection: DeskState['connection'] }>();
</script>

<template>
  <header class="bar">
    <div id="tabs" class="tabs"><slot name="tabs" /></div>
    <slot name="actions" />
    <p role="status" data-testid="connection" :data-state="connection">
      {{ connection === 'open' ? '' : connection }}
    </p>
  </header>
</template>

<style scoped>
.bar {
  flex: none;
  display: flex;
  align-items: stretch;
  gap: 12px;
  height: 47px;
  box-sizing: border-box;
  padding: 0 12px;
  background: var(--bar);
  border-bottom: 1px solid var(--border);
}
.tabs {
  flex: 1;
  min-width: 0;
  display: flex;
}
p {
  margin: 0;
  align-self: center;
  color: var(--muted);
  font-size: var(--fs);
}
[data-state='closed'],
[data-state='reconnecting'] {
  color: var(--danger);
}
</style>
