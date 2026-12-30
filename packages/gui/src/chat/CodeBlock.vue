<script setup lang="ts">
import { onUnmounted, ref } from 'vue';

const SAID_MS = 1_500;

const props = defineProps<{ text: string }>();
const label = ref('Copy');
let timer: ReturnType<typeof setTimeout> | undefined;

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.text);
    label.value = 'Copied';
  } catch {
    label.value = 'Not copied';
  }
  clearTimeout(timer);
  timer = setTimeout(() => (label.value = 'Copy'), SAID_MS);
}
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <div class="code-block">
    <pre><code>{{ text }}</code></pre>
    <!-- The focus stays where it was, such as in the message being written. -->
    <button
      type="button"
      aria-live="polite"
      title="Copy this block"
      data-testid="copy-code"
      @mousedown.prevent
      @click.stop="copy"
    >
      {{ label }}
    </button>
  </div>
</template>

<style scoped>
.code-block {
  position: relative;
}
/* Room for the button past the end of the longest line. */
.code-block > pre {
  padding-right: 76px;
}
button {
  position: absolute;
  top: 5px;
  right: 6px;
  padding: 1px 7px;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  background: var(--panel-2);
  color: var(--muted);
  font-family: var(--sans);
  font-size: var(--fs-s);
  user-select: none;
  cursor: pointer;
}
button:hover,
button:focus-visible {
  color: var(--fg);
}
</style>
