<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { OPEN_WINDOWS } from '../ui/windows.ts';
import { focusComposer } from '../chat/focus.ts';
import type { Desk } from '../desk/store.ts';
import type { Launcher } from '../launch/store.ts';
import { routeDrop } from '../platform/native-files.ts';
import { clickOutside } from '../ui/outside.ts';
import { carriesFiles, droppedPaths } from './paths.ts';
import type { References } from './store.ts';

const props = defineProps<{ desk: Desk; references: References; launcher: Launcher }>();
const state = props.references.state;
const session = computed(() => props.desk.state.selected?.session ?? null);
const path = ref('');
const dragging = ref(false);

watch(session, (id) => void props.references.show(id), { immediate: true });

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const shown = ref(false);
const outside = clickOutside(() => dialog.value?.close());

function open(): void {
  if (!session.value || !dialog.value || dialog.value.open) return;
  dialog.value.showModal();
  shown.value = true;
}

function closed(): void {
  shown.value = false;
  // What held the focus before may be gone, as the palette is: it stays in the closed dialog.
  const active = document.activeElement;
  if (active === document.body || dialog.value?.contains(active)) void focusComposer();
}

defineExpose({ open, shown });

watch(session, () => dialog.value?.close());
watch(() => state.asked, open);

function fileName(full: string): string {
  return full.split(/[\\/]/).pop() ?? full;
}

function size(bytes: number | null): string {
  if (bytes === null) return '';
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} B`;
}

async function add(): Promise<void> {
  const value = path.value.trim();
  if (!value) return;
  path.value = '';
  await props.references.add([value]);
}

// The whole window takes a drop: documents go to the selected session.
function over(event: DragEvent): void {
  if (!session.value || event.defaultPrevented || !carriesFiles(event.dataTransfer)) return;
  event.preventDefault();
  dragging.value = true;
}

function leave(event: DragEvent): void {
  if (!event.relatedTarget) dragging.value = false;
}

function drop(event: DragEvent): void {
  if (!dragging.value || !event.dataTransfer || event.defaultPrevented) return;
  event.preventDefault();
  dragging.value = false;
  const { paths, unnamed } = droppedPaths(event.dataTransfer);
  if (paths.length > 0) void props.references.drop(paths);
  else if (unnamed > 0) {
    props.references.fail(
      'The browser gives no path for a dropped file: type its absolute path below.',
    );
  }
}

// The desktop shell gives the paths of a drop itself; images go to the composer, and an open launch
// proposal takes the documents.
const windows = inject(OPEN_WINDOWS, null);
const stopNativeDrop = props.desk.platform.onDrop?.((paths, at) => {
  if (windows?.takesDrops(at)) return;
  const { references } = routeDrop(paths, !!props.launcher.state.session);
  if (session.value && references.length > 0) void props.references.drop(references);
});

onMounted(() => {
  window.addEventListener('dragover', over);
  window.addEventListener('dragleave', leave);
  window.addEventListener('drop', drop);
});
onBeforeUnmount(() => {
  stopNativeDrop?.();
  window.removeEventListener('dragover', over);
  window.removeEventListener('dragleave', leave);
  window.removeEventListener('drop', drop);
});
</script>

<template>
  <p v-if="dragging" class="drop" data-testid="references-drop">
    Drop to attach to every agent of this session
  </p>
  <dialog
    ref="dialog"
    class="window"
    aria-labelledby="references-title"
    data-testid="references-window"
    @close="closed"
    @mousedown="outside.press"
    @mouseup="outside.release"
  >
    <section
      v-if="session"
      class="references"
      aria-labelledby="references-title"
      data-testid="references"
    >
      <h3 id="references-title">References</h3>
      <ul v-if="state.references.length > 0">
        <li
          v-for="reference in state.references"
          :key="reference.id"
          :data-testid="`reference-${reference.id}`"
        >
          <span class="title" :title="reference.path">
            {{ reference.title ?? fileName(reference.path) }}
          </span>
          <span v-if="reference.missing" class="missing">missing</span>
          <span v-else class="muted">{{ size(reference.bytes) }}</span>
          <button
            type="button"
            class="link"
            :aria-label="`Detach ${reference.title ?? fileName(reference.path)}`"
            :data-testid="`reference-remove-${reference.id}`"
            @click="references.remove(reference.id)"
          >
            detach
          </button>
        </li>
      </ul>
      <p v-else class="muted empty">None. Every agent's brief lists them.</p>
      <form class="add" @submit.prevent="add">
        <input
          v-model="path"
          autofocus
          data-testid="references-path"
          aria-label="Absolute path of a markdown document"
          placeholder="/absolute/path/to/spec.md, or drop it"
        />
        <button type="submit" data-testid="references-add" :disabled="!path.trim()">Attach</button>
      </form>
      <p v-if="state.error" class="error" role="alert" data-testid="references-error">
        {{ state.error }}
      </p>
    </section>
  </dialog>
</template>

<style scoped>
.window {
  width: min(36rem, 92vw);
  padding: 0;
  border-radius: 14px;
}
.references {
  padding: 16px 18px;
  font-size: var(--fs-l);
  color: var(--fg);
}
h3 {
  margin: 0 0 6px;
  font-size: var(--fs-xs, 10px);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted, #9c9c96);
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 0;
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
}
.muted {
  color: var(--muted, #9c9c96);
}
.missing {
  color: var(--danger, #f87171);
}
.empty,
.drop {
  margin: 0;
}
.drop {
  position: fixed;
  inset: 8px;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--accent);
  border-radius: 14px;
  color: var(--accent);
  pointer-events: none;
}
.add {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}
.add input {
  flex: 1;
  min-width: 0;
  font: inherit;
  color: inherit;
  background: var(--bg, #131417);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 4px;
  padding: 2px 6px;
}
.add button {
  border: 1px solid var(--border-strong, #3a3c43);
  background: none;
  color: var(--fg-2, #c9c9c4);
  border-radius: 4px;
  padding: 2px 8px;
  cursor: pointer;
}
.add button:disabled {
  opacity: 0.5;
  cursor: default;
}
.link {
  border: none;
  background: none;
  color: var(--accent, #f59e0b);
  cursor: pointer;
  font-size: var(--fs-s, 11px);
}
.error {
  margin: 6px 0 0;
  color: var(--danger, #f87171);
  white-space: pre-wrap;
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
