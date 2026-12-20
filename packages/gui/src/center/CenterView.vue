<script setup lang="ts">
import { computed } from 'vue';
import type { Chat } from '../chat/store.ts';
import type { Launcher } from '../launch/store.ts';
import type { Pupitre } from '../pupitre/store.ts';
import QuestionsCard from '../questions/QuestionsCard.vue';
import TriageCard from '../triage/TriageCard.vue';
import type { Center } from './center.ts';
import { createGestures } from './gestures.ts';

const props = defineProps<{ pupitre: Pupitre; chat: Chat; launcher: Launcher; center: Center }>();
const gestures = createGestures(props.pupitre, props.chat, props.launcher, props.center);
const view = computed(() => props.center.state.view);
const card = computed(() =>
  view.value.type === 'questions' || view.value.type === 'triage' ? view.value : null,
);
const back = computed(() => props.pupitre.state.selected?.agent ?? 'main');
const sessionName = computed(
  () => props.pupitre.state.sessions.find((item) => item.id === card.value?.session)?.name ?? '',
);
</script>

<template>
  <section v-if="card" class="center-view" data-testid="center-view">
    <header>
      <button type="button" class="back" data-testid="center-back" @click="center.close()">
        ← {{ back }}
      </button>
      <h2 data-testid="center-title">
        {{ card.type }}<template v-if="card.agent"> · {{ card.agent }}</template>
      </h2>
      <span v-if="sessionName" class="session">{{ sessionName }}</span>
    </header>
    <div class="body">
      <QuestionsCard
        v-if="card.type === 'questions'"
        :key="`questions-${card.agent}`"
        :pupitre="pupitre"
        :session="card.session"
        :agent="card.agent"
        @close="center.close()"
        @discuss="gestures.toMain(card.session)"
      />
      <TriageCard
        v-else
        :key="`triage-${card.agent}`"
        :pupitre="pupitre"
        :session="card.session"
        :agent="card.agent"
        @close="center.close()"
        @discuss="gestures.toMain(card.session)"
        @in-main="(text) => gestures.askMain(card!.session, text)"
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
