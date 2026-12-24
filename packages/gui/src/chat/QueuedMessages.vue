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
  held?: boolean | undefined;
  picked?: string | undefined;
  editing?: string | undefined;
}>();
const emit = defineEmits<{ withdraw: [id: string]; steer: [id: string] }>();

// The server sends a queued message as soon as its turn ends, unless it holds the queue.
const onHold = computed(() => props.session && (!props.running || props.held));
// Only the session's queue goes out one message per turn.
const first = computed(() => props.messages.find((message) => message.state === 'queued')?.id);
function stateOf(message: QueuedMessage): string {
  if (message.state === 'forced') return 'Sending after this tool';
  if (!props.session || onHold.value) return 'Queued';
  return message.id === first.value ? 'Goes when this turn ends' : 'Goes after the one above';
}
const announced = computed(() => {
  const at = props.messages.findIndex((message) => message.id === props.picked);
  const message = props.messages[at];
  if (!message) return '';
  const state = stateOf(message).toLowerCase();
  return `${at + 1} of ${props.messages.length}, ${state}: ${message.label ?? message.text}`;
});
// The one Ctrl+Enter acts on from the field.
const next = computed(() => {
  if (!props.session || props.picked !== undefined) return undefined;
  return (props.messages.find((message) => message.state === 'forced') ?? props.messages[0])?.id;
});
const hint = computed(() => {
  const picked = props.messages.find((message) => message.id === props.picked);
  if (!picked) return null;
  if (!props.session || picked.label !== undefined) {
    return 'j k to move · Delete removes · Esc goes back';
  }
  return picked.state === 'forced'
    ? 'j k to move · Ctrl+Enter interrupts the turn · Delete removes · Esc goes back'
    : 'j k to move · Enter edits · Delete removes · Ctrl+Enter sends now · Esc goes back';
});
</script>

<template>
  <section
    v-if="messages.length > 0"
    class="queued"
    :aria-label="`Not read by ${name} yet`"
    data-testid="queued"
  >
    <p v-if="onHold" class="note" data-testid="queued-title">
      On hold · your next message goes first, these follow
    </p>
    <ul>
      <li
        v-for="message in messages"
        :key="message.id"
        :class="{ picked: message.id === picked }"
        :aria-current="message.id === picked ? 'true' : undefined"
        data-testid="queued-message"
      >
        <span class="state" data-testid="queued-state">{{ stateOf(message) }}</span>
        <span class="text">{{ message.label ?? message.text }}</span>
        <img
          v-for="(image, index) in message.images ?? []"
          :key="index"
          :src="imageUrl(image)"
          alt="attached image"
        />
        <!-- The second click of a double click would interrupt the turn. -->
        <button
          v-if="message.id === next && message.id !== editing"
          type="button"
          class="how"
          data-testid="queued-steer"
          :aria-label="`${message.state === 'forced' ? 'Interrupt the turn' : 'Send now'} (Ctrl+Enter)`"
          :title="message.state === 'forced' ? 'Interrupt the turn' : 'Send now'"
          @mousedown.prevent
          @click="$event.detail > 1 || emit('steer', message.id)"
        >
          Ctrl+Enter
        </button>
        <button
          type="button"
          class="remove"
          data-testid="queued-cancel"
          :aria-label="`Remove: ${message.label ?? (message.text || 'image')}`"
          title="Remove"
          @click="emit('withdraw', message.id)"
        >
          ×
        </button>
      </li>
    </ul>
    <p class="sr" aria-live="polite" data-testid="queued-announced">{{ announced }}</p>
    <p class="note" aria-live="polite" data-testid="queued-hint">{{ hint }}</p>
  </section>
</template>

<style scoped>
.queued {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fs-l);
  container-type: inline-size;
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.note {
  margin: 0;
  padding: 0 4px;
  font-size: var(--fs);
  color: var(--muted);
}
.note:empty {
  position: absolute;
}
ul {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 10rem;
  overflow-y: auto;
}
li {
  position: relative;
  display: flex;
  flex: none;
  align-items: baseline;
  gap: 10px;
  padding: 8px 14px;
  border-radius: 10px;
  background: var(--panel-2);
}
li.picked {
  background: var(--selected);
}
.state {
  color: var(--muted);
  white-space: nowrap;
}
.text {
  flex: 1;
  min-width: 0;
  max-height: 4.5em;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.how {
  padding: 0;
  border: 0;
  background: none;
  font-size: var(--fs);
  color: var(--muted);
  white-space: nowrap;
  cursor: pointer;
}
.how:hover {
  color: var(--fg-strong);
  text-decoration: underline;
}
img {
  height: 32px;
  max-width: 64px;
  object-fit: cover;
  border-radius: 4px;
}
.remove {
  position: absolute;
  top: 6px;
  right: 8px;
  padding: 0 6px;
  border: 0;
  background: none;
  color: var(--muted);
  opacity: 0;
}
li:hover .remove,
.remove:focus-visible {
  opacity: 1;
  color: var(--fg-strong);
}
/* Room for the other button, so a near miss removes nothing. */
li:has(.how) {
  padding-right: 44px;
}
li:not(:has(.how)):is(:hover, :focus-within) {
  padding-right: 36px;
}
/* Beside its state, a message would be left a few letters a line. */
@container (max-width: 30rem) {
  li {
    flex-wrap: wrap;
    row-gap: 2px;
  }
  .state {
    flex: 1;
    min-width: 0;
    white-space: normal;
  }
  .text,
  img {
    order: 1;
  }
  .text {
    flex-basis: 100%;
  }
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
