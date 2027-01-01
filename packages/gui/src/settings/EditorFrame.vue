<script setup lang="ts">
import { nextTick, ref } from 'vue';
import type { FrameItem } from './store.ts';

const props = defineProps<{
  items: readonly FrameItem[];
  selected: string | null;
  empty: string;
  addLabel?: string;
  add?: { group: string; label: string } | null;
}>();
const emit = defineEmits<{ select: [id: string]; add: [] }>();
const list = ref<HTMLElement | null>(null);

const groups = (): { title: string | null; items: FrameItem[] }[] => {
  const grouped: { title: string | null; items: FrameItem[] }[] = [];
  for (const item of props.items) {
    const title = item.group ?? null;
    const last = grouped.at(-1);
    if (last && last.title === title) last.items.push(item);
    else grouped.push({ title, items: [item] });
  }
  return grouped;
};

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
      <template v-for="(group, groupIndex) in groups()" :key="group.title ?? groupIndex">
        <div v-if="group.title" class="group">
          <span>{{ group.title }}</span>
          <button
            v-if="add && add.group === group.title"
            type="button"
            class="add"
            :aria-label="add.label"
            data-testid="frame-add"
            @click="emit('add')"
          >
            New
          </button>
        </div>
        <button
          v-for="item in group.items"
          :key="item.id"
          type="button"
          role="option"
          class="item"
          :aria-selected="selected === item.id"
          :tabindex="tabOf(item.id, items.indexOf(item))"
          :data-item="item.id"
          :data-testid="`frame-${item.id}`"
          @click="emit('select', item.id)"
        >
          <span class="name">{{ item.label }}</span>
          <span class="layer">{{ item.layer }}</span>
        </button>
      </template>
      <div v-if="items.length === 0 && add" class="group">
        <span>{{ add.group }}</span>
        <button
          type="button"
          class="add"
          :aria-label="add.label"
          data-testid="frame-add"
          @click="emit('add')"
        >
          New
        </button>
      </div>
      <button
        v-if="addLabel"
        type="button"
        class="new"
        data-testid="settings-new"
        @click="emit('add')"
      >
        {{ addLabel }}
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
.group {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  padding: 6px 0 0 12px;
  font-weight: 600;
  font-size: 15px;
  color: var(--fg-2);
}
.add {
  height: 44px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-strong);
  font-weight: 500;
}
.new {
  width: 100%;
  min-height: 44px;
  margin-top: 8px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: transparent;
}
</style>
