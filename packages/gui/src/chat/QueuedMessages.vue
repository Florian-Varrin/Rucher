<script setup lang="ts">
import type { SendMoment } from '@rucher/protocol';
import { computed, ref, useTemplateRef, watch } from 'vue';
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
const emit = defineEmits<{ withdraw: [id: string]; choose: [id: string, moment: SendMoment] }>();

// The server sends a queued message as soon as its turn ends, unless it holds the queue.
const onHold = computed(() => props.session && (!props.running || props.held));
// Only the session's queue goes out one message per turn.
const first = computed(() => props.messages.find((message) => message.state === 'queued')?.id);
function stateOf(message: QueuedMessage): string {
  if (message.words) return message.words;
  if (message.timing?.chosen === 'now') return 'Sending now';
  if (message.state === 'forced') return 'Sending after this call';
  if (!props.session || onHold.value) return 'Queued';
  return message.id === first.value ? 'Goes when this turn ends' : 'Goes after the one above';
}
const announced = computed(() => {
  const at = props.messages.findIndex((message) => message.id === props.picked);
  const message = props.messages[at];
  if (!message) return '';
  const state = stateOf(message).toLowerCase();
  const place = `${at + 1} of ${props.messages.length}`;
  if (message.notice) return `${place}, ${message.notice.title}. ${message.notice.text}`;
  return `${place}, ${state}: ${message.label ?? message.text}`;
});
// The one Ctrl+Enter acts on.
const next = computed(() => {
  if (!props.session) return undefined;
  if (props.picked !== undefined) return props.picked;
  return (props.messages.find((message) => message.state === 'forced') ?? props.messages[0])?.id;
});
function enterDoes(message: QueuedMessage): string {
  if (message.label !== undefined) return '';
  if (message.images || !message.imageCount) return ' · Enter takes it back';
  return props.session && message.state === 'queued' ? ' · Enter edits' : '';
}
const hint = computed(() => {
  const picked = props.messages.find((message) => message.id === props.picked);
  if (!picked) return null;
  const changes = props.session && (picked.label === undefined || picked.timing?.next);
  const sends = changes ? ' · Ctrl+Enter changes when it is sent' : '';
  const loses = picked.notice ? ` · ${picked.notice.removal}` : '';
  return `j k to move${enterDoes(picked)} · Delete removes${sends} · Esc goes back${loses}`;
});

function nameOf(message: QueuedMessage): string {
  return message.notice?.title ?? message.label ?? (message.text || 'image');
}

// A message the server wrote offers only what would change it, and nothing without a choice.
function choices(message: QueuedMessage) {
  const options = message.timing?.options ?? [];
  if (message.label === undefined) return options;
  return options.filter(
    (option) => !option.unavailable && option.moment !== message.timing?.chosen,
  );
}

const list = useTemplateRef<HTMLElement>('list');
watch(
  () => props.picked,
  () => list.value?.querySelector('.picked')?.scrollIntoView({ block: 'nearest' }),
  { flush: 'post' },
);

// A choice made from the field is heard, as no button has the focus then.
const moved = ref('');
watch(
  () => props.messages.map(({ id, timing }) => [id, timing?.chosen] as const),
  (now, before) => {
    const chosen = new Map(before);
    for (const [id, moment] of now) {
      const message = props.messages.find((each) => each.id === id);
      if (!message?.timing || !chosen.get(id) || chosen.get(id) === moment) continue;
      const label = message.timing.options.find((option) => option.moment === moment)?.label;
      moved.value = `${label}: ${nameOf(message)}`;
    }
  },
);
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
    <ul ref="list">
      <li
        v-for="message in messages"
        :key="message.id"
        :class="{ picked: message.id === picked, server: message.notice }"
        :aria-current="message.id === picked ? 'true' : undefined"
        data-testid="queued-message"
      >
        <div v-if="message.notice" class="notice" data-testid="queued-notice">
          <strong data-testid="queued-from">{{ message.notice.title }}</strong>
          <p data-testid="queued-said">{{ message.notice.text }}</p>
          <span v-if="message.words" class="state" data-testid="queued-state">{{
            message.words
          }}</span>
          <details v-if="message.notice.details" data-testid="queued-details">
            <summary>{{ message.notice.details.label }}</summary>
            <pre tabindex="0">{{ message.notice.details.text }}</pre>
          </details>
        </div>
        <template v-else>
          <span class="state" data-testid="queued-state">{{ stateOf(message) }}</span>
          <span class="text">{{ message.label ?? message.text }}</span>
        </template>
        <img
          v-for="(image, index) in message.images ?? []"
          :key="index"
          :src="imageUrl(image)"
          alt="attached image"
        />
        <button
          v-if="!message.unsent"
          type="button"
          class="remove"
          data-testid="queued-cancel"
          :aria-label="`Remove: ${nameOf(message)}`"
          :aria-describedby="message.notice ? `loses-${message.id}` : undefined"
          :title="message.notice?.removal ?? 'Remove'"
          @click="emit('withdraw', message.id)"
        >
          ×
        </button>
        <span v-if="message.notice" :id="`loses-${message.id}`" class="why loses">{{
          message.notice.removal
        }}</span>
        <div
          v-if="choices(message).length > 0 && message.id !== editing"
          class="when"
          role="group"
          :aria-label="`When to send: ${nameOf(message)}`"
        >
          <template v-for="option in choices(message)" :key="option.moment">
            <!-- A double click would reach the message that takes the place of one sent. -->
            <button
              type="button"
              class="moment"
              :data-testid="`queued-${option.moment}`"
              :aria-pressed="
                message.label === undefined ? option.moment === message.timing?.chosen : undefined
              "
              :aria-disabled="option.unavailable ? 'true' : undefined"
              :aria-describedby="
                option.unavailable ? `why-${message.id}-${option.moment}` : undefined
              "
              :title="option.unavailable"
              @mousedown.prevent
              @click="
                $event.detail > 1 || option.unavailable || emit('choose', message.id, option.moment)
              "
            >
              {{ option.label }}
            </button>
            <span
              v-if="option.unavailable"
              :id="`why-${message.id}-${option.moment}`"
              class="why"
              >{{ option.unavailable }}</span
            >
          </template>
          <span v-if="message.id === next && message.timing?.next" class="key">Ctrl+Enter</span>
        </div>
      </li>
    </ul>
    <p class="sr" aria-live="polite" data-testid="queued-announced">{{ announced }}</p>
    <p class="note" aria-live="polite" data-testid="queued-hint">{{ hint }}</p>
    <p class="sr" aria-live="polite" data-testid="queued-moved">{{ moved }}</p>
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
  max-height: 14rem;
  overflow-y: auto;
}
li {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  flex: none;
  row-gap: 6px;
  align-items: baseline;
  gap: 10px;
  padding: 8px 36px 8px 14px;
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
  flex: 1 1 10rem;
  min-width: 0;
  max-height: 4.5em;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
li.server {
  border-left: 3px double var(--muted);
}
.notice {
  flex: 1 1 10rem;
  min-width: 0;
}
.notice p {
  margin: 2px 0 0;
}
summary {
  width: fit-content;
  font-size: var(--fs);
  color: var(--muted);
  cursor: pointer;
}
summary:focus-visible,
pre:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
pre {
  max-height: 7rem;
  margin: 4px 0 0;
  overflow: auto;
  font: inherit;
  font-size: var(--fs);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* Not on hover: the list would grow and move the button from under the pointer. */
.remove:focus-visible + .loses {
  position: static;
  order: 3;
  flex-basis: 100%;
  width: auto;
  height: auto;
  clip-path: none;
  white-space: normal;
  color: var(--muted);
}
.when {
  display: flex;
  flex-wrap: wrap;
  order: 2;
  flex-basis: 100%;
  align-items: center;
  gap: 4px;
  font-size: var(--fs);
}
.moment {
  padding: 1px 8px;
  border: 1px solid var(--muted);
  border-radius: 6px;
  background: none;
  font-size: var(--fs);
  color: var(--muted);
  white-space: nowrap;
  cursor: pointer;
}
.moment:hover {
  color: var(--fg-strong);
}
.moment[aria-pressed='true'] {
  border-color: var(--focus);
  background: var(--selected);
  color: var(--fg-strong);
  font-weight: 600;
}
.moment[aria-disabled='true'] {
  border-style: dashed;
  color: var(--muted);
  opacity: 0.5;
  cursor: not-allowed;
}
.why {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.moment[aria-disabled='true']:is(:hover, :focus-visible) + .why {
  position: static;
  order: 1;
  flex-basis: 100%;
  width: auto;
  height: auto;
  clip-path: none;
  white-space: normal;
  color: var(--muted);
}
.key {
  margin-left: 6px;
  color: var(--muted);
  white-space: nowrap;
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
li.server .remove,
li:hover .remove,
.remove:focus-visible {
  opacity: 1;
  color: var(--fg-strong);
}
/* Beside its state, a message would be left a few letters a line. */
@container (max-width: 30rem) {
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
