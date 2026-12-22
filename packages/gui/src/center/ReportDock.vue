<script setup lang="ts">
import type { Chat } from '../chat/store.ts';
import type { Launcher } from '../launch/store.ts';
import type { Desk } from '../desk/store.ts';
import ReportCard from '../report/ReportCard.vue';
import type { Center } from './center.ts';
import { createGestures } from './gestures.ts';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  launcher: Launcher;
  center: Center;
  session: string;
  agent: string | null;
  pick?: string | undefined;
}>();
const gestures = createGestures(props.desk, props.launcher, props.center);
</script>

<template>
  <ReportCard
    :key="`report-${agent ?? ''}`"
    dock
    :desk="desk"
    :session="session"
    :agent="agent"
    :pick="pick"
    :asked="center.state.asked"
    @close="center.close()"
    @done="(line) => center.finish(line)"
    @answer="(next) => center.open({ type: 'questions', session, agent: next })"
    @triage="(next) => center.open({ type: 'triage', session, agent: next })"
    @proposal="(id) => gestures.openProposal(session, id)"
  />
</template>
