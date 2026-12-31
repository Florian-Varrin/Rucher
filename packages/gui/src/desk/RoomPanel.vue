<script setup lang="ts">
import type { RoomView } from '@rucher/protocol';
import { onMounted, onUnmounted, ref } from 'vue';
import { visible } from '../chat/tools.ts';
import { commandState } from './room.ts';
import StartNow from './StartNow.vue';

defineProps<{
  room: RoomView;
  // The session in view: a command of another one names its own.
  session: string;
  // The commands whose forced start is under way.
  starting?: ReadonlySet<string> | undefined;
  // What the server said of the last forced start.
  told?: string | null | undefined;
}>();
const emit = defineEmits<{ start: [command: string] }>();

const line = ref<HTMLElement | null>(null);

const TICK_MS = 15_000;
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  timer = setInterval(() => (now.value = Date.now()), TICK_MS);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <section class="computer" aria-labelledby="room-title" data-testid="room">
    <h2 id="room-title">Computer</h2>
    <p ref="line" tabindex="-1" data-testid="room-line">{{ room.text }}</p>
    <ul v-if="room.commands.length > 0" aria-label="Heavy commands">
      <li
        v-for="command in room.commands"
        :key="command.id"
        :data-testid="`command-${command.id}`"
        :data-state="command.state"
      >
        <span class="command" :title="visible(command.command)">{{
          visible(command.command)
        }}</span>
        <span class="state">{{ commandState(command, session, now) }}</span>
        <StartNow
          v-if="command.forceStart && !starting?.has(command.id)"
          :id="command.id"
          class="force"
          :name="visible(command.command)"
          :question="command.forceStart.question"
          :home="line"
          @start="emit('start', command.id)"
        />
      </li>
    </ul>
    <p v-if="told" class="told" role="status" data-testid="room-told">{{ told }}</p>
  </section>
</template>

<style scoped>
.computer {
  padding: 20px 10px 0;
  color: var(--muted);
}
h2 {
  margin: 0 0 4px;
  font-size: var(--fs-xl);
  font-weight: 600;
  color: var(--fg-2);
}
p {
  margin: 0;
  font-size: var(--fs-l);
}
ul {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}
li {
  display: flex;
  flex-direction: column;
}
.command {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
  font-size: var(--fs);
  color: var(--fg-2);
}
.state {
  font-size: var(--fs);
  overflow-wrap: anywhere;
}
.told {
  margin-top: 8px;
  color: var(--warning);
}
.force {
  padding: 2px 0 4px;
}
</style>
