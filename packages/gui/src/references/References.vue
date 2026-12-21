<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Desk } from '../desk/store.ts';
import type { Launcher } from '../launch/store.ts';
import { routeDrop } from '../platform/native-files.ts';
import { carriesFiles, droppedPaths } from './paths.ts';
import type { References } from './store.ts';

const props = defineProps<{ desk: Desk; references: References; launcher: Launcher }>();
const state = props.references.state;
const session = computed(() => props.desk.state.selected?.session ?? null);
const path = ref('');
const dragging = ref(false);

watch(session, (id) => void props.references.show(id), { immediate: true });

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
  if (paths.length > 0) void props.references.add(paths);
  else if (unnamed > 0) {
    props.references.fail(
      'The browser gives no path for a dropped file: type its absolute path below.',
    );
  }
}

// The desktop shell gives the paths of a drop itself; images go to the composer, and an open launch
// proposal takes the documents.
const stopNativeDrop = props.desk.platform.onDrop?.((paths) => {
  const { references } = routeDrop(paths, !!props.launcher.state.session);
  if (session.value && references.length > 0) void props.references.add(references);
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
  <section
    v-if="session"
    class="references"
    :class="{ dragging }"
    aria-labelledby="references-title"
    data-testid="references"
  >
    <h3 id="references-title">References</h3>
    <p v-if="dragging" class="drop" data-testid="references-drop">
      Drop to attach to every agent of this session
    </p>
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
</template>

<style scoped>
.references {
  padding: 8px 10px 10px;
  font-size: var(--fs, 12px);
  color: var(--fg, #e6e6e3);
}
.references.dragging {
  outline: 2px dashed var(--accent, #f59e0b);
  outline-offset: -4px;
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
  color: var(--accent, #f59e0b);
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
  outline: 2px solid var(--accent, #f59e0b);
  outline-offset: 1px;
}
</style>
