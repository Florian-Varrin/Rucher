<script setup lang="ts">
import type { PendingPermission } from '@rucher/protocol';
import type { ContextGaugeText } from './context.ts';
import PermissionCard from './PermissionCard.vue';
import {
  agentAction,
  type AgentView,
  gesturesOf,
  rowGesture,
  runTag,
  statusEmoji,
} from './status.ts';
import type { Desk } from './store.ts';

defineProps<{
  desk: Desk;
  agent: AgentView;
  permissions: readonly PendingPermission[];
  // The session runs in the server, so its gestures go through it.
  served: boolean;
  context?: ContextGaugeText | undefined;
  harness?: string | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
  workflow?: string | undefined;
  reordering?: boolean | undefined;
}>();
const emit = defineEmits<{ act: []; answer: []; triage: []; next: []; move: [delta: number] }>();
</script>

<template>
  <li :data-testid="`agent-${agent.name}`" :data-status="agent.status">
    <button type="button" class="agent" :aria-label="`Act on ${agent.name}`" @click="emit('act')">
      <span class="icon" aria-hidden="true">{{ statusEmoji(agent.status) }}</span>
      <span class="text">
        <span class="line">
          <span v-if="agent.pinned" aria-label="pinned">📌</span>
          <strong class="name">{{ agent.name }}</strong>
          <span class="kind">[{{ agent.abbr }}]</span>
          <span v-if="runTag({ harness, model, effort })" class="run">{{
            runTag({ harness, model, effort })
          }}</span>
          <span v-if="workflow" class="run">{{ workflow }}</span>
          <span
            v-if="context"
            class="context"
            :class="{ warn: context.warning }"
            :title="context.warning ?? undefined"
            :data-testid="`context-${agent.name}`"
            >{{ context.text }}</span
          >
        </span>
        <span v-if="agentAction(agent)" class="action">{{ agentAction(agent) }}</span>
      </span>
    </button>
    <p v-if="context?.warning" class="note warn">{{ context.warning }}</p>
    <p v-if="agent.note" class="note">{{ agent.note }}</p>
    <div v-if="reordering" class="gestures">
      <button
        type="button"
        :data-testid="`pin-up-${agent.name}`"
        :aria-label="`Move ${agent.name} up`"
        @click="emit('move', -1)"
      >
        ↑
      </button>
      <button
        type="button"
        :data-testid="`pin-down-${agent.name}`"
        :aria-label="`Move ${agent.name} down`"
        @click="emit('move', 1)"
      >
        ↓
      </button>
    </div>
    <div v-else-if="served && !agent.blocked" class="gestures">
      <button
        v-if="gesturesOf(agent).answer"
        type="button"
        :data-testid="`answer-${agent.name}`"
        :aria-label="`Answer ${agent.name}'s questions`"
        @click="emit('answer')"
      >
        answer
      </button>
      <button
        v-if="gesturesOf(agent).triage"
        type="button"
        :data-testid="`triage-${agent.name}`"
        :aria-label="`Triage ${agent.name}'s findings`"
        @click="emit('triage')"
      >
        triage
      </button>
      <button
        v-if="rowGesture(agent, served)"
        type="button"
        :data-testid="`next-${agent.name}`"
        :aria-label="`Next action of ${agent.name}`"
        @click="emit('next')"
      >
        next
      </button>
    </div>
    <PermissionCard
      v-for="permission in permissions"
      :key="permission.id"
      :desk="desk"
      :permission="permission"
      :who="agent.name"
    />
  </li>
</template>

<style scoped>
li {
  padding: 2px 0;
}
.agent {
  all: unset;
  box-sizing: border-box;
  display: flex;
  gap: 8px;
  align-items: flex-start;
  width: 100%;
  padding: 5px 6px;
  cursor: pointer;
  border-radius: 5px;
}
.agent:hover {
  background: var(--hover);
}
.agent:focus-visible {
  outline: 2px solid var(--accent);
}
.icon {
  flex: none;
}
.text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.line {
  display: flex;
  gap: 6px;
  align-items: baseline;
}
.name {
  font-family: var(--mono);
  font-weight: 500;
  color: var(--fg);
}
.kind,
.run,
.context {
  font-family: var(--mono);
  font-size: var(--fs-s);
  color: var(--muted);
}
.context {
  margin-left: auto;
}
.action {
  color: var(--muted);
  font-size: var(--fs-s);
}
.context.warn,
.note.warn {
  color: var(--warning);
}
.note {
  margin: 0 0 0 30px;
  font-size: var(--fs-s);
  font-style: italic;
  color: var(--muted);
}
.gestures {
  display: flex;
  gap: 2px;
  margin: 0 0 2px 24px;
}
.gestures button {
  font: inherit;
  font-size: var(--fs-s);
  border: none;
  background: transparent;
  color: var(--accent);
  border-radius: 4px;
  padding: 1px 6px;
  cursor: pointer;
}
.gestures button:hover {
  background: var(--hover);
  color: var(--fg);
}
.gestures button:focus-visible {
  outline: 2px solid var(--accent);
}
</style>
