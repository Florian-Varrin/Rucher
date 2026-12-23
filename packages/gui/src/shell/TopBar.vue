<script setup lang="ts">
import type { DeskState } from '../desk/store.ts';

defineProps<{ connection: DeskState['connection'] }>();
</script>

<template>
  <header class="bar">
    <h1>rucher</h1>
    <div id="tabs" class="tabs"><slot name="tabs" /></div>
    <slot name="actions" />
    <p role="status" data-testid="connection" :data-state="connection">
      <span class="dot" aria-hidden="true"></span>server
      <span class="sr">{{ connection }}</span>
    </p>
  </header>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 34px;
  padding: 0 12px;
  background: var(--panel);
  border-bottom: 1px solid var(--border);
  font-size: var(--fs);
}
h1 {
  margin: 0;
  font-family: var(--mono);
  font-size: var(--fs-l);
  font-weight: 600;
  color: var(--accent);
}
.tabs {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
}
p {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: var(--fs-s);
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--muted-2);
}
[data-state='open'] .dot {
  background: var(--ok);
}
[data-state='connecting'] .dot {
  background: var(--accent);
}
[data-state='closed'] .dot,
[data-state='reconnecting'] .dot {
  background: var(--danger);
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
