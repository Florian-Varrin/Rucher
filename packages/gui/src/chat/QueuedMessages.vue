<script setup lang="ts">
import { imageUrl } from './images.ts';
import type { QueuedMessage } from './thread.ts';

defineProps<{ messages: readonly QueuedMessage[]; name: string }>();
const emit = defineEmits<{ withdraw: [id: string] }>();
</script>

<template>
  <section
    v-if="messages.length > 0"
    class="queued"
    :aria-label="`Not read by ${name} yet`"
    data-testid="queued"
  >
    <p class="title">Queued · {{ name }} reads it at its next step</p>
    <ul>
      <li v-for="message in messages" :key="message.id" data-testid="queued-message">
        <span class="text">{{ message.text }}</span>
        <img
          v-for="(image, index) in message.images ?? []"
          :key="index"
          :src="imageUrl(image)"
          alt="attached image"
        />
        <button
          type="button"
          data-testid="queued-cancel"
          :aria-label="`Cancel: ${message.text || 'image'}`"
          @click="emit('withdraw', message.id)"
        >
          Cancel
        </button>
      </li>
    </ul>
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
.title {
  margin: 0 0 4px;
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
