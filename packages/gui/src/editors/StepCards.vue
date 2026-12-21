<script setup lang="ts">
import type { WorkflowStep } from '@rucher/protocol';
import Pills from '../ui/Pills.vue';
import { VIA_NOTES } from './chain.ts';

function runText(run: WorkflowStep['run']): string {
  return typeof run === 'object' && run
    ? [run.harness, run.model].filter(Boolean).join('/')
    : String(run);
}

defineProps<{
  steps: readonly WorkflowStep[];
  kinds: string[];
  // The supervisor gestures of each kind, as text.
  gestures: Record<string, string>;
}>();
</script>

<template>
  <ol class="cards" data-testid="resolved">
    <li v-for="(step, index) in steps" :key="index" class="card">
      <span class="index">{{ index + 1 }}</span>
      <div class="body">
        <div v-if="index > 0" class="line">
          <span class="key">via</span>
          <Pills
            :model-value="step.via ?? 'spawn'"
            :label="`Step ${index + 1} via`"
            :options="['promote', 'spawn']"
            readonly
          />
          <span class="note">{{ VIA_NOTES[step.via ?? 'spawn'] }}</span>
        </div>
        <div class="line">
          <span class="key">type</span>
          <Pills
            :model-value="step.kind"
            :label="`Step ${index + 1} type`"
            :options="kinds.includes(step.kind) ? kinds : [...kinds, step.kind]"
            readonly
          />
        </div>
        <div v-if="step.mode" class="line">
          <span class="key">mode</span>
          <Pills
            :model-value="step.mode"
            :label="`Step ${index + 1} mode`"
            :options="[step.mode]"
            readonly
          />
        </div>
        <div v-if="step.run" class="line">
          <span class="key">run</span>
          <span class="note">{{ runText(step.run) }}</span>
        </div>
        <div v-if="step.then" class="line">
          <span class="key">then</span>
          <Pills
            :model-value="step.then"
            :label="`Step ${index + 1} then`"
            :options="[step.then]"
            readonly
          />
        </div>
        <p v-if="step.loop" class="note">
          loop back {{ step.loop.back }}{{ step.loop.rounds ? ` × ${step.loop.rounds}` : '' }}
          <template v-if="step.loop.exhausted"> · then {{ step.loop.exhausted }}</template>
        </p>
        <p v-if="gestures[step.kind]" class="note">
          supervisor gesture before the next step: {{ gestures[step.kind] }}
        </p>
      </div>
    </li>
  </ol>
</template>

<style scoped>
.cards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card {
  display: flex;
  gap: 14px;
  padding: 12px 16px;
  border: 1px solid var(--border, #2c2e34);
  border-radius: 8px;
  background: var(--panel, #17181b);
}
.index {
  font-family: var(--mono, ui-monospace, monospace);
  color: var(--muted, #9c9c96);
  width: 1rem;
}
.body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.key,
.note {
  color: var(--muted, #9c9c96);
  font-size: var(--fs-s, 11px);
  margin: 0;
}
</style>
