<script setup lang="ts">
import type { PendingPermission } from '@rucher/protocol';
import type { ContextGaugeText } from './context.ts';
import PermissionCard from './PermissionCard.vue';
import { agentAction, type AgentView, gesturesOf, runTag, statusEmoji } from './status.ts';
import type { Pupitre } from './store.ts';

defineProps<{
  pupitre: Pupitre;
  agent: AgentView;
  permissions: readonly PendingPermission[];
  // The session runs in the server, so its gestures go through it.
  served: boolean;
  context?: ContextGaugeText | undefined;
  harness?: string | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
  workflow?: string | undefined;
}>();
const emit = defineEmits<{ open: []; answer: []; triage: []; next: [] }>();
</script>

<template>
  <li :data-testid="`agent-${agent.name}`" :data-status="agent.status">
    <button type="button" class="agent" :aria-label="`Open ${agent.name}`" @click="emit('open')">
      <span v-if="agent.pinned" aria-label="pinned">📌</span>
      <span aria-hidden="true">{{ statusEmoji(agent.status) }}</span>
      <span class="kind">[{{ agent.abbr }}]</span>
      <strong>{{ agent.name }}</strong>
      <span v-if="runTag({ harness, model, effort })" class="run">{{
        runTag({ harness, model, effort })
      }}</span>
      <span v-if="workflow" class="run">{{ workflow }}</span>
      <span v-if="agentAction(agent)" class="action">{{ agentAction(agent) }}</span>
      <span
        v-if="context"
        class="context"
        :class="{ warn: context.warning }"
        :title="context.warning ?? undefined"
        :data-testid="`context-${agent.name}`"
        >{{ context.text }}</span
      >
    </button>
    <p v-if="context?.warning" class="note warn">{{ context.warning }}</p>
    <p v-if="agent.note" class="note">{{ agent.note }}</p>
    <div v-if="served && !agent.blocked" class="gestures">
      <button
        v-if="gesturesOf(agent).answer"
        type="button"
        :data-testid="`answer-${agent.name}`"
        :aria-label="`Answer ${agent.name}'s questions`"
        @click="emit('answer')"
      >
        Answer
      </button>
      <button
        v-if="gesturesOf(agent).triage"
        type="button"
        :data-testid="`triage-${agent.name}`"
        :aria-label="`Triage ${agent.name}'s findings`"
        @click="emit('triage')"
      >
        Triage
      </button>
      <button
        v-if="agent.status !== 'running'"
        type="button"
        :data-testid="`next-${agent.name}`"
        :aria-label="`Next action of ${agent.name}`"
        @click="emit('next')"
      >
        Next
      </button>
    </div>
    <PermissionCard
      v-for="permission in permissions"
      :key="permission.id"
      :pupitre="pupitre"
      :permission="permission"
      :who="agent.name"
    />
  </li>
</template>

<style scoped>
li {
  padding: 0.15rem 0;
}
.agent {
  all: unset;
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  width: 100%;
  cursor: pointer;
  border-radius: 4px;
}
.agent:hover {
  background: var(--hover);
}
.agent:focus-visible {
  outline: 2px solid var(--accent);
}
.kind {
  font-family: var(--mono);
  font-size: 0.8em;
  color: var(--muted);
}
.run {
  font-family: var(--mono);
  font-size: 0.75rem;
  color: var(--muted);
}
.action {
  color: var(--muted);
  margin-left: auto;
  font-size: 0.85rem;
}
.context {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 0.75rem;
  color: var(--muted);
}
.action ~ .context {
  margin-left: 0;
}
.context.warn,
.note.warn {
  color: var(--warning);
}
.note {
  margin: 0 0 0 1.6rem;
  font-size: 0.8rem;
  font-style: italic;
  color: var(--muted);
}
.gestures {
  display: flex;
  gap: 0.4rem;
  margin: 0.2rem 0 0 1.6rem;
}
.gestures button {
  font: inherit;
  border: 1px solid var(--accent);
  background: var(--field);
  color: inherit;
  border-radius: 4px;
  padding: 0.05rem 0.6rem;
  font-size: 0.8rem;
  cursor: pointer;
}
.gestures button:focus-visible {
  outline: 2px solid var(--accent);
}
</style>
