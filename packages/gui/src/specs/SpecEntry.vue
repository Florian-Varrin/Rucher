<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue';
import Markdown from '../chat/Markdown.vue';
import { clickOutside } from '../ui/outside.ts';
import type { Specs } from './store.ts';

const props = defineProps<{ specs: Specs }>();
const state = props.specs.state;

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const outside = clickOutside(() => dialog.value?.close());

const isMarkdown = (file: string) => /\.(md|markdown)$/i.test(file);

watch(
  () => state.shown,
  async (shown) => {
    if (!dialog.value) return;
    if (!shown) return dialog.value.close();
    if (!dialog.value.open) dialog.value.showModal();
    await nextTick();
    dialog.value.querySelector<HTMLElement>('[data-testid="specs-back"]')?.focus();
  },
  { flush: 'post' },
);
</script>

<template>
  <dialog
    ref="dialog"
    class="window"
    aria-label="Spec entry"
    data-testid="specs-window"
    @close="specs.back()"
    @mousedown="outside.press"
    @mouseup="outside.release"
    @dragover.prevent.stop
    @drop.prevent.stop
  >
    <article v-if="state.shown" data-testid="specs-entry">
      <button type="button" class="link" data-testid="specs-back" @click="specs.back()">
        ← back
      </button>
      <p class="muted path">
        {{ state.shown.file
        }}<template v-if="state.shown.revision !== null">
          · revision {{ state.shown.revision }}</template
        >
      </p>
      <Markdown v-if="isMarkdown(state.shown.file)" :text="state.shown.text" />
      <pre v-else class="plain">{{ state.shown.text }}</pre>
    </article>
  </dialog>
</template>

<style scoped>
.window {
  width: min(48rem, 92vw);
  max-height: 80vh;
  padding: 0;
  border-radius: 14px;
}
article {
  padding: 16px 18px;
  font-size: var(--fs-l);
  color: var(--fg);
}
p {
  margin: 4px 0;
}
.path,
.plain {
  font-family: var(--mono);
  overflow-wrap: anywhere;
}
.plain {
  white-space: pre-wrap;
}
.muted {
  color: var(--muted);
}
.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-family: var(--mono);
  font-size: var(--fs-s);
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
