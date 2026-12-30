<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { menu } from './menu.ts';
import { clipboardOf, textItems } from './text-menu.ts';

const props = defineProps<{ platform: { clipboardText?(): Promise<string | null> } }>();
const emit = defineEmits<{ error: [error: unknown] }>();

const element = ref<HTMLElement | null>(null);
const position = ref({ left: '0px', top: '0px' });

const inside = (event: Event): boolean => element.value?.contains(event.target as Node) === true;

// The webview's own menu never appears.
function cancel(event: Event): void {
  event.preventDefault();
  if (!inside(event)) menu.close();
}

function openText(event: MouseEvent): void {
  if (inside(event) || !(event.target instanceof Element)) return;
  const items = textItems(event, clipboardOf(props.platform), (error) => emit('error', error));
  menu.open({ items, x: event.clientX, y: event.clientY, target: event.target });
}

const HELD = ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph'];

function key(event: KeyboardEvent): void {
  if (menu.state.items.length === 0 || HELD.includes(event.key)) return;
  // A dialog that closed by itself took the menu with it: nobody sees what a key would pick.
  if (!element.value?.isConnected) {
    menu.close();
    return;
  }
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  switch (plain ? event.key : '') {
    case 'ArrowDown':
      menu.move(1);
      break;
    case 'ArrowUp':
      menu.move(-1);
      break;
    case 'Home':
      menu.move(1, -1);
      break;
    case 'End':
      menu.move(-1, menu.state.items.length);
      break;
    case 'Enter':
    case ' ':
      if (!event.repeat) menu.pick();
      break;
    case 'Escape':
      menu.close();
      break;
    default:
      menu.close();
      return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
}

function away(event: Event): void {
  if (!inside(event)) menu.close();
}

const LISTENERS = [
  ['contextmenu', cancel, true],
  ['contextmenu', openText, false],
  ['keydown', key, true],
  ['mousedown', away, true],
  ['wheel', away, true],
  ['blur', () => menu.close(), false],
  ['resize', () => menu.close(), false],
] as [string, EventListener, boolean][];

onMounted(() => {
  for (const [type, listener, capture] of LISTENERS) {
    window.addEventListener(type, listener, capture);
  }
});
onUnmounted(() => {
  for (const [type, listener, capture] of LISTENERS) {
    window.removeEventListener(type, listener, capture);
  }
  menu.close();
});

// Kept inside the window, once its size is known and each time it changes.
watch(
  [
    () => menu.state.items,
    () => menu.state.armed,
    () => menu.state.items.map((item) => item.disabled && item.reason).join('\n'),
  ],
  async () => {
    const { x, y } = menu.state;
    position.value = { left: `${x}px`, top: `${y}px` };
    await nextTick();
    if (!element.value) return;
    const { offsetWidth: width, offsetHeight: height } = element.value;
    position.value = {
      left: `${Math.max(0, Math.min(x, window.innerWidth - width - 4))}px`,
      top: `${Math.max(0, Math.min(y, window.innerHeight - height - 4))}px`,
    };
  },
);
</script>

<template>
  <Teleport v-if="menu.state.container" :to="menu.state.container">
    <div
      ref="element"
      class="context-menu"
      role="menu"
      :style="position"
      data-testid="context-menu"
    >
      <button
        v-for="(item, index) in menu.state.items"
        :key="item.id"
        type="button"
        role="menuitem"
        tabindex="-1"
        :class="{ active: index === menu.state.active }"
        :disabled="item.disabled"
        :data-testid="`menu-${item.id}`"
        @mousedown.prevent
        @mousemove="menu.state.active = index"
        @click="$event.detail <= 1 && menu.pick(item)"
      >
        {{ menu.state.armed === item.id ? item.confirm : item.label }}
        <span v-if="item.disabled && item.reason" class="reason" :title="item.reason">{{
          item.reason
        }}</span>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.context-menu {
  position: fixed;
  z-index: 100;
  display: flex;
  flex-direction: column;
  /* Its width must not depend on where it stands. */
  box-sizing: border-box;
  width: max-content;
  min-width: 150px;
  max-width: calc(100vw - 8px);
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--panel-2);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.5);
}
button {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 6px 10px;
  border: 0;
  border-radius: 5px;
  background: none;
  font-size: var(--fs);
  text-align: left;
}
button:disabled {
  opacity: 1;
  color: var(--muted-2);
}
.reason {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--muted);
  font-size: var(--fs-xs);
  /* A smaller font on the same baseline must not make the entry taller. */
  line-height: 1.2;
}
button.active:not(:disabled) {
  background: var(--selected);
  color: var(--fg-strong);
}
</style>
