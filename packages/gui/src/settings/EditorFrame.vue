<script setup lang="ts">
import { nextTick, ref } from 'vue';
import type { FrameItem } from './store.ts';

const props = defineProps<{
  items: readonly FrameItem[];
  selected: string | null;
  empty: string;
}>();
const emit = defineEmits<{ select: [id: string] }>();
const list = ref<HTMLElement | null>(null);

function tabOf(id: string, index: number): number {
  if (props.selected) return props.selected === id ? 0 : -1;
  return index === 0 ? 0 : -1;
}

async function move(delta: 1 | -1): Promise<void> {
  if (props.items.length === 0) return;
  const at = props.items.findIndex((item) => item.id === props.selected);
  const next = props.items[(Math.max(at, 0) + delta + props.items.length) % props.items.length];
  if (!next) return;
  emit('select', next.id);
  await nextTick();
  list.value?.querySelector<HTMLElement>(`[data-item="${CSS.escape(next.id)}"]`)?.focus();
}

function keydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  event.stopPropagation();
  void move(event.key === 'ArrowDown' ? 1 : -1);
}
</script>

<template>
  <div class="frame" data-testid="settings-frame">
    <div
      ref="list"
      class="list"
      role="listbox"
      aria-label="Items"
      data-testid="settings-list"
      @keydown="keydown"
    >
      <button
        v-for="(item, index) in items"
        :key="item.id"
        type="button"
        role="option"
        class="item"
        :aria-selected="selected === item.id"
        :tabindex="tabOf(item.id, index)"
        :data-item="item.id"
        :data-testid="`frame-${item.id}`"
        @click="emit('select', item.id)"
      >
        <span class="name">{{ item.label }}</span>
        <span class="layer">{{ item.layer }}</span>
      </button>
      <p v-if="items.length === 0" class="empty">{{ empty }}</p>
    </div>
    <div class="detail" data-testid="settings-detail">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.frame {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
}
.list {
  flex: 0 0 250px;
  box-sizing: border-box;
  padding: 8px 12px 16px;
  border-right: 1px solid var(--border);
  overflow-y: auto;
}
.item {
  width: 100%;
  min-height: 44px;
  border: 0;
  border-radius: 8px;
  padding: 5px 12px;
  text-align: left;
  background: transparent;
}
.item[aria-selected='true'] {
  background: var(--selected);
}
.name {
  display: block;
  font-weight: 500;
}
.layer {
  display: block;
  font-size: var(--fs);
  color: var(--muted);
}
.detail {
  flex: 1 1 0;
  min-width: 0;
  overflow-y: auto;
  padding: 18px 24px 24px;
}
.empty {
  color: var(--muted);
  padding: 12px;
}
</style>
