<script setup lang="ts">
import type { Chat } from '../chat/store.ts';
import type { Launcher } from '../launch/store.ts';
import type { Pupitre } from '../pupitre/store.ts';
import ReportCard from '../report/ReportCard.vue';
import type { Center } from './center.ts';
import { createGestures } from './gestures.ts';

const props = defineProps<{
  pupitre: Pupitre;
  chat: Chat;
  launcher: Launcher;
  center: Center;
  session: string;
  agent: string | null;
}>();
const gestures = createGestures(props.pupitre, props.chat, props.launcher, props.center);
</script>

<template>
  <ReportCard
    :key="`report-${agent ?? ''}`"
    dock
    :pupitre="pupitre"
    :session="session"
    :agent="agent"
    @close="center.close()"
    @done="(line) => center.finish(line)"
    @answer="(next) => center.open({ type: 'questions', session, agent: next })"
    @triage="(next) => center.open({ type: 'triage', session, agent: next })"
    @spawn="(preset) => gestures.spawn(session, preset)"
    @in-main="(text) => gestures.askMain(session, text)"
  />
</template>
