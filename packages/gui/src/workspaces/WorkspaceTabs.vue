<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import { direction, stepOf } from '../shell/commands.ts';
import type { Workspaces } from './store.ts';

const props = defineProps<{ workspaces: Workspaces }>();
const menuOpen = ref(false);
const tabs = useTemplateRef<HTMLElement>('tabs');
const add = useTemplateRef<HTMLElement>('add');
const plus = useTemplateRef<HTMLElement>('plus');
const closed = computed(() =>
  props.workspaces.known.value.filter((name) => !props.workspaces.opened.value.includes(name)),
);

async function focusTab(name: string): Promise<void> {
  await nextTick();
  tabs.value?.querySelector<HTMLElement>(`[data-workspace="${CSS.escape(name)}"]`)?.focus();
}

function pick(name: string): void {
  props.workspaces.open(name);
  props.workspaces.activate(name);
  menuOpen.value = false;
  void focusTab(name);
}

function onEsc(event: KeyboardEvent): void {
  if (!menuOpen.value) return;
  event.preventDefault();
  menuOpen.value = false;
  plus.value?.focus();
}

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  if (next && !add.value?.contains(next)) menuOpen.value = false;
}

function onPointerDown(event: PointerEvent): void {
  if (!add.value?.contains(event.target as Node)) menuOpen.value = false;
}

onMounted(() => document.addEventListener('pointerdown', onPointerDown));
onUnmounted(() => document.removeEventListener('pointerdown', onPointerDown));

function onKey(event: KeyboardEvent, name: string): void {
  const order = props.workspaces.opened.value;
  const index = order.indexOf(name);
  const way = direction(event);
  if (way === 'left' || way === 'right') {
    const next = order[index + stepOf(way)];
    if (!next) return;
    event.preventDefault();
    props.workspaces.activate(next);
    void focusTab(next);
  } else if (event.key === 'Delete') {
    event.preventDefault();
    const neighbour = order[index + 1] ?? order[index - 1];
    props.workspaces.close(name);
    if (neighbour) void focusTab(neighbour);
  }
}
</script>

<template>
  <div class="workspace-tabs" data-testid="workspace-tabs">
    <div ref="tabs" role="tablist" aria-label="Workspaces" class="list">
      <div
        v-for="name in workspaces.opened.value"
        :key="name"
        role="presentation"
        class="tab"
        :class="{ active: name === workspaces.active.value }"
      >
        <button
          type="button"
          role="tab"
          class="name"
          :data-workspace="name"
          :data-testid="`workspace-tab-${name}`"
          :aria-selected="name === workspaces.active.value"
          :tabindex="name === workspaces.active.value ? 0 : -1"
          aria-keyshortcuts="Delete"
          @click="workspaces.activate(name)"
          @keydown="onKey($event, name)"
        >
          <span class="label">{{ name }}</span>
          <span
            v-if="workspaces.badge(name) > 0"
            class="badge"
            title="waiting on you"
            data-testid="workspace-badge"
          >
            {{ workspaces.badge(name) }}
          </span>
        </button>
        <button
          type="button"
          class="close"
          tabindex="-1"
          aria-hidden="true"
          :title="`Close ${name} (Delete)`"
          :data-testid="`workspace-close-${name}`"
          @click="workspaces.close(name)"
        >
          ×
        </button>
      </div>
    </div>
    <div ref="add" class="add" @keydown.esc="onEsc" @focusout="onFocusOut">
      <button
        type="button"
        ref="plus"
        class="plus"
        :aria-expanded="menuOpen"
        data-testid="workspace-add"
        @click="menuOpen = !menuOpen"
      >
        + workspace
      </button>
      <div v-if="menuOpen" class="menu" data-testid="workspace-menu">
        <button
          v-for="name in closed"
          :key="name"
          type="button"
          :data-testid="`workspace-open-${name}`"
          @mousedown.prevent
          @click="pick(name)"
        >
          {{ name }}
        </button>
        <span v-if="closed.length === 0" class="none">No other workspace</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.workspace-tabs {
  display: flex;
  align-items: stretch;
  min-width: 0;
  white-space: nowrap;
}
.list {
  display: flex;
  min-width: 0;
  overflow-x: auto;
}
.tab {
  display: flex;
  align-items: stretch;
  border-bottom: 2px solid transparent;
  color: var(--muted);
}
.tab.active {
  background: var(--bg);
  border-bottom-color: var(--fg);
  color: var(--fg-strong);
  font-weight: 600;
}
.tab button,
.plus,
.menu button {
  background: none;
  border: 0;
  border-radius: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.tab button:focus-visible,
.plus:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
.name {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 5px 0 14px;
}
.badge {
  color: var(--accent);
  font-weight: 500;
}
.tab .close {
  padding: 0 14px 0 5px;
  color: var(--muted-2);
  font-weight: 400;
}
.tab .close:hover {
  color: var(--danger);
}
.plus {
  height: 100%;
  padding: 0 14px;
  color: var(--muted);
}
.plus:hover,
.menu button:hover {
  color: var(--fg);
}
.add {
  position: relative;
}
.menu {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  min-width: 160px;
  padding: 4px;
  background: var(--panel-2);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
}
.menu button {
  padding: 5px 8px;
  text-align: left;
}
.none {
  padding: 5px 8px;
  color: var(--muted-2);
}
</style>
