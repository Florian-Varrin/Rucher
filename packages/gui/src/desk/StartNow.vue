<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue';

const props = defineProps<{
  // What it starts, in the test ids and for a screen reader.
  id: string;
  name: string;
  question: string;
  // Takes the focus when the offer goes.
  home: HTMLElement | null;
}>();
const emit = defineEmits<{ start: [] }>();

const asking = ref(false);
const offer = ref<HTMLButtonElement | null>(null);
const cancel = ref<HTMLButtonElement | null>(null);
const block = ref<HTMLElement | null>(null);

function start(): void {
  asking.value = false;
  props.home?.focus();
  emit('start');
}

onBeforeUnmount(() => {
  if (block.value?.contains(document.activeElement)) props.home?.focus();
});

async function ask(wanted: boolean): Promise<void> {
  asking.value = wanted;
  await nextTick();
  (wanted ? cancel : offer).value?.focus();
}

// Only the question closes, not the window it may be in.
function escape(event: KeyboardEvent): void {
  if (!asking.value) return;
  event.preventDefault();
  event.stopPropagation();
  void ask(false);
}
</script>

<template>
  <div ref="block" class="force" @keydown.esc="escape">
    <template v-if="asking">
      <p :data-testid="`start-question-${id}`">{{ question }}</p>
      <button type="button" :data-testid="`start-confirm-${id}`" @click="start">Start now</button>
      <button ref="cancel" type="button" @click="ask(false)">Keep waiting</button>
    </template>
    <button
      v-else
      ref="offer"
      type="button"
      :data-testid="`start-${id}`"
      :aria-label="`Start ${name} now`"
      @click="ask(true)"
    >
      Start now…
    </button>
  </div>
</template>

<style scoped>
.force {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
p {
  flex-basis: 100%;
  margin: 0;
  font-size: var(--fs);
  overflow-wrap: anywhere;
}
button {
  padding: 2px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: none;
  font-size: var(--fs);
}
button:hover {
  background: var(--hover);
}
button:focus-visible {
  outline: 2px solid var(--focus);
}
</style>
