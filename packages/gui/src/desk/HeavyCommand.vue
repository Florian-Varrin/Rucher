<script setup lang="ts">
import type { RoomCommand } from '@rucher/protocol';
import { computed, ref } from 'vue';
import { visible } from '../chat/tools.ts';
import HeavyTag from './HeavyTag.vue';
import { commandState } from './room.ts';
import StartNow from './StartNow.vue';

const props = defineProps<{
  command: RoomCommand;
  now: number;
  // A forced start is under way.
  starting?: boolean | undefined;
  // Not under its agent's row: says whose it is.
  apart?: boolean | undefined;
  // What the server said of the last one.
  told?: string | null | undefined;
  // Takes the focus when the offer goes; the command itself without one.
  home?: HTMLElement | null | undefined;
}>();
const emit = defineEmits<{ start: [] }>();

const block = ref<HTMLElement | null>(null);
const line = computed(() => visible(props.command.command));
</script>

<template>
  <div
    ref="block"
    class="command"
    role="group"
    :aria-label="`Heavy command ${line}`"
    tabindex="-1"
    :data-testid="`command-${command.id}`"
    :data-state="command.state"
  >
    <p class="line">
      <span class="text" :title="line">{{ line }}</span>
      <HeavyTag v-if="command.heavy" :heavy="command.heavy" />
      <span class="state">{{ commandState(command, now) }}</span>
    </p>
    <p v-if="apart && command.whose" data-testid="command-whose">{{ command.whose }}</p>
    <p v-if="command.wait" class="wait">{{ command.wait }}</p>
    <StartNow
      v-if="command.forceStart && !starting"
      :id="command.id"
      class="force"
      :name="line"
      :question="command.forceStart.question"
      :home="home ?? block"
      @start="emit('start')"
    />
    <p v-if="told" class="told" role="status" data-testid="command-told">{{ told }}</p>
  </div>
</template>

<style scoped>
.command {
  padding: 2px 0 2px 12px;
  border-left: 2px solid var(--border-strong);
  color: var(--muted);
  font-size: var(--fs);
}
.command:focus-visible {
  outline: 2px solid var(--focus);
}
p {
  margin: 0;
  overflow-wrap: anywhere;
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 6px;
}
.text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
  color: var(--fg-2);
}
.state {
  flex: none;
  margin-left: auto;
}
.force {
  padding: 2px 0;
}
.told {
  color: var(--warning);
}
</style>
