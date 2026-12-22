<script setup lang="ts">
import { computed } from 'vue';
import type { Chat } from '../chat/store.ts';
import type { Launcher } from '../launch/store.ts';
import type { Desk } from '../desk/store.ts';
import ThreadView from '../discussion/ThreadView.vue';
import QuestionsCard from '../questions/QuestionsCard.vue';
import TriageCard from '../triage/TriageCard.vue';
import { type Center, centerCard } from './center.ts';
import { createGestures } from './gestures.ts';

const props = defineProps<{ desk: Desk; chat: Chat; launcher: Launcher; center: Center }>();
const gestures = createGestures(props.desk, props.launcher, props.center);
const card = computed(() => centerCard(props.center.state.view));
const sessionName = computed(() => {
  const id = card.value?.session;
  if (!id) return '';
  return props.desk.state.sessions.find((item) => item.id === id)?.name ?? id.slice(0, 8);
});
</script>

<template>
  <section v-if="card" class="center-view" data-testid="center-view">
    <header>
      <slot name="lead" />
      <button
        type="button"
        class="back"
        data-testid="center-back"
        :title="sessionName"
        @click="center.close()"
      >
        ← {{ sessionName }}
      </button>
      <h2 data-testid="center-title">
        {{ card.type }}<template v-if="card.agent"> · {{ card.agent }}</template>
      </h2>
      <span v-if="sessionName" class="session">{{ sessionName }}</span>
      <slot name="trail" />
    </header>
    <div class="body">
      <QuestionsCard
        v-if="card.type === 'questions'"
        :key="`questions-${card.agent}`"
        :desk="desk"
        :session="card.session"
        :agent="card.agent"
        @close="center.close()"
        @done="(line) => center.finish(line)"
        @next="(line) => gestures.openNext(card!.session, card!.agent, line)"
        @discuss="(thread) => gestures.openThread(card!.session, thread)"
      />
      <ThreadView
        v-else-if="card.type === 'thread'"
        :key="`thread-${card.thread}`"
        :desk="desk"
        :chat="chat"
        :session="card.session"
        :agent="card.agent"
        :thread="card.thread"
        @back="(item) => center.open({ type: item, session: card!.session, agent: card!.agent })"
        @close="center.close()"
        @done="(line) => center.finish(line)"
      />
      <TriageCard
        v-else
        :key="`triage-${card.agent}`"
        :desk="desk"
        :session="card.session"
        :agent="card.agent"
        @close="center.close()"
        @done="(line) => center.finish(line)"
        @discuss="(thread) => gestures.openThread(card!.session, thread)"
      />
    </div>
  </section>
</template>

<style scoped>
.center-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--panel);
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 34px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
}
h2 {
  margin: 0;
  font-family: var(--mono);
  font-size: var(--fs-l);
  font-weight: 500;
}
.back {
  padding: 2px 8px;
  font-size: var(--fs-s);
  background: transparent;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session {
  margin-left: auto;
  font-family: var(--mono);
  font-size: var(--fs-s);
  color: var(--muted);
}
.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
</style>
