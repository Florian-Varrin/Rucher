<script setup lang="ts">
import { computed } from 'vue';
import { imageUrl } from './images.ts';
import type { QueuedMessage } from './thread.ts';

const props = defineProps<{
  messages: readonly QueuedMessage[];
  name: string;
  // The session's queue, whose messages can be edited and sent now.
  session?: boolean | undefined;
  running?: boolean | undefined;
  picked?: string | undefined;
}>();
const emit = defineEmits<{ withdraw: [id: string] }>();

// The server sends a queued message as soon as its turn ends, unless it holds the queue.
const title = computed(() =>
  props.session && !props.running
    ? 'On hold · your next message goes first, these follow'
    : `Queued for ${props.name}`,
);
const announced = computed(() => {
  const at = props.messages.findIndex((message) => message.id === props.picked);
  const message = props.messages[at];
  if (!message) return '';
  const state = message.state === 'forced' ? 'sending after this tool' : 'queued';
  return `${at + 1} of ${props.messages.length}, ${state}: ${message.label ?? message.text}`;
});
const hint = computed(() => {
  const picked = props.messages.find((message) => message.id === props.picked);
  if (!picked) return props.session ? 'Ctrl+Enter sends now · ↑ selects' : '↑ selects';
  if (!props.session || picked.label !== undefined) return 'Delete removes · Esc goes back';
  return picked.state === 'forced'
    ? 'Ctrl+Enter interrupts the turn · Delete removes · Esc goes back'
    : 'Enter edits · Delete removes · Ctrl+Enter sends now · Esc goes back';
});
</script>

<template>
  <section
    v-if="messages.length > 0"
    class="queued"
    :aria-label="`Not read by ${name} yet`"
    data-testid="queued"
  >
    <p class="title" data-testid="queued-title">{{ title }}</p>
    <ul>
      <li
        v-for="message in messages"
        :key="message.id"
        :class="{ picked: message.id === picked }"
        :aria-current="message.id === picked ? 'true' : undefined"
        data-testid="queued-message"
      >
        <span class="state" data-testid="queued-state">{{
          message.state === 'forced' ? 'Sending after this tool' : 'Queued'
        }}</span>
        <span class="text">{{ message.label ?? message.text }}</span>
        <img
          v-for="(image, index) in message.images ?? []"
          :key="index"
          :src="imageUrl(image)"
          alt="attached image"
        />
        <button
          type="button"
          data-testid="queued-cancel"
          :aria-label="`Remove: ${message.label ?? (message.text || 'image')}`"
          @click="emit('withdraw', message.id)"
        >
          Remove
        </button>
      </li>
    </ul>
    <p class="sr" aria-live="polite" data-testid="queued-announced">{{ announced }}</p>
    <p class="title" aria-live="polite" data-testid="queued-hint">{{ hint }}</p>
  </section>
</template>

<style scoped>
.queued {
  margin: 0 14px 6px;
  padding: 6px 8px;
  border: 1px dashed var(--border-strong, #3a3c43);
  border-radius: 6px;
  font-size: var(--fs, 12px);
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.title {
  margin: 0;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
}
ul {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 10rem;
  overflow-y: auto;
}
li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 0 4px;
  border-radius: 4px;
}
li.picked {
  background: var(--selected, #23242a);
}
.state {
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  white-space: nowrap;
}
.text {
  flex: 1;
  min-width: 0;
  max-height: 4.5em;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--fg-2, #c9c9c4);
}
img {
  height: 32px;
  max-width: 64px;
  object-fit: cover;
  border-radius: 4px;
}
button {
  border: 1px solid var(--border-strong, #3a3c43);
  background: none;
  color: var(--fg-2, #c9c9c4);
  border-radius: 4px;
  padding: 0 8px;
  font: inherit;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--accent, #f59e0b);
  outline-offset: 1px;
}
</style>
