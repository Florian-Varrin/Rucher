<script setup lang="ts">
import type { PupitreState } from '../pupitre/store.ts';
import type { View } from './view.ts';

defineProps<{ view: View; connection: PupitreState['connection'] }>();
const emit = defineEmits<{ view: [view: View] }>();

const ENTRIES: { id: View; label: string; testid?: string }[] = [
  { id: 'sessions', label: 'Sessions', testid: 'open-sessions' },
  { id: 'editors', label: 'Types & workflows', testid: 'open-editors' },
  { id: 'config', label: 'Config', testid: 'open-config' },
];
</script>

<template>
  <header class="bar">
    <h1>rucher</h1>
    <div id="tabs" class="tabs"><slot name="tabs" /></div>
    <slot name="actions" />
    <nav aria-label="Views">
      <button
        v-for="entry in ENTRIES"
        :key="entry.id"
        type="button"
        :class="{ on: view === entry.id }"
        :aria-current="view === entry.id ? 'page' : undefined"
        :data-testid="entry.testid"
        :disabled="entry.id !== 'sessions' && connection !== 'open'"
        @click="emit('view', entry.id)"
      >
        {{ entry.label }}
      </button>
    </nav>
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
nav {
  display: flex;
  gap: 2px;
}
nav button {
  padding: 4px 9px;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--muted);
}
nav button:hover:not(:disabled) {
  color: var(--fg);
}
nav button.on {
  color: var(--fg);
  background: var(--panel-2);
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
