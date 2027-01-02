<script setup lang="ts" generic="Value extends string | number | null">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, useId, watch } from 'vue';

const props = defineProps<{
  value: Value;
  options: readonly { value: string | number | null; label: string; disabled?: boolean }[];
  disabled?: boolean | undefined;
}>();
const emit = defineEmits<{ change: [value: Value] }>();

const GAP = 4;
const MAX_HEIGHT = 320;
const PAGE = 10;

const attrs = useAttrs();
const id = useId();
const button = ref<HTMLButtonElement | null>(null);
const list = ref<HTMLElement | null>(null);
const open = ref(false);
const active = ref(-1);
const container = ref<Element | string>('body');
const position = ref<Record<string, string>>({});
const naming = ref<Record<string, unknown>>({});

const current = computed(() => props.options.findIndex((option) => option.value === props.value));
const label = computed(() => props.options[current.value]?.label ?? '');

// The first usable option from `from`, going by `step` and around.
function find(
  from: number,
  step: 1 | -1,
  matches: (index: number) => boolean = () => true,
): number {
  const count = props.options.length;
  for (let tried = 0; tried < count; tried++) {
    const index = (((from + step * tried) % count) + count) % count;
    if (!props.options[index]!.disabled && matches(index)) return index;
  }
  return -1;
}

const startsWith =
  (letter: string) =>
  (index: number): boolean =>
    props.options[index]!.label.trim().toLowerCase().startsWith(letter.toLowerCase());

// Without wrapping: the ends of a list stop the arrows.
function move(step: 1 | -1): void {
  for (let index = active.value + step; index >= 0 && index < props.options.length; index += step) {
    if (!props.options[index]!.disabled) {
      activate(index);
      return;
    }
  }
}

function page(step: 1 | -1): void {
  for (let moved = 0; moved < PAGE; moved++) move(step);
}

function activate(index: number): void {
  if (index < 0) return;
  active.value = index;
  void nextTick(() => list.value?.children[index]?.scrollIntoView?.({ block: 'nearest' }));
}

async function place(): Promise<void> {
  position.value = { maxHeight: `${MAX_HEIGHT}px` };
  await nextTick();
  if (!button.value || !list.value) return;
  const field = button.value.getBoundingClientRect();
  position.value = { ...position.value, minWidth: `${field.width}px` };
  await nextTick();
  if (!list.value) return;
  const { offsetWidth: width, offsetHeight: height } = list.value;
  const below = window.innerHeight - field.bottom - 2 * GAP;
  const above = field.top - 2 * GAP;
  const up = height > below && above > below;
  const room = Math.min(MAX_HEIGHT, up ? above : below);
  position.value = {
    minWidth: `${field.width}px`,
    maxHeight: `${room}px`,
    left: `${Math.max(GAP, Math.min(field.left, window.innerWidth - width - GAP))}px`,
    top: `${up ? field.top - GAP - Math.min(height, room) : field.bottom + GAP}px`,
  };
  list.value.children[active.value]?.scrollIntoView?.({ block: 'nearest' });
}

const inside = (target: EventTarget | null): boolean =>
  button.value?.contains(target as Node) === true || list.value?.contains(target as Node) === true;

function away(event: Event): void {
  if (inside(event.target)) return;
  close();
  // A press on the dimmed page closes the list only, not the window too.
  if (event.type === 'mousedown' && (event.target as Element).tagName === 'DIALOG') {
    event.preventDefault();
    event.stopPropagation();
  }
}

// The list does not follow a field that moves.
function scrolled(event: Event): void {
  if ((event.target as Node).contains(button.value)) close();
}

const LISTENERS = [
  ['mousedown', away, true],
  ['wheel', away, true],
  ['scroll', scrolled, true],
  ['blur', () => close(), false],
  ['resize', () => close(), false],
] as [string, EventListener, boolean][];

function listen(on: boolean): void {
  for (const [type, listener, capture] of LISTENERS) {
    if (on) window.addEventListener(type, listener, capture);
    else window.removeEventListener(type, listener, capture);
  }
}

// What names the field names its list: the field itself would name it by its value.
function listName(field: HTMLElement): Record<string, unknown> {
  const labelledby = attrs['aria-labelledby'];
  if (labelledby) return { 'aria-labelledby': labelledby };
  if (attrs['aria-label']) return { 'aria-label': attrs['aria-label'] };
  const around = field.closest('label')?.cloneNode(true) as HTMLElement | undefined;
  around?.querySelector('[role="combobox"]')?.remove();
  return { 'aria-label': around?.textContent?.replace(/\s+/g, ' ').trim() };
}

// A label's text would press the field: like a native select's, it only focuses it.
function labelled(event: Event): void {
  if (button.value?.contains(event.target as Node)) return;
  event.preventDefault();
  button.value?.focus();
}

let around: HTMLLabelElement | null = null;
onMounted(() => {
  around = button.value?.closest('label') ?? null;
  around?.addEventListener('click', labelled);
});

function show(at = current.value): void {
  const element = button.value;
  if (!element || props.disabled) return;
  // A modal dialog makes everything outside it inert.
  container.value = element.closest('dialog') ?? element.ownerDocument.body;
  // Not every webview focuses a clicked button.
  element.focus({ preventScroll: true });
  naming.value = listName(element);
  open.value = true;
  const option = props.options[at];
  active.value = option && !option.disabled ? at : find(0, 1);
  listen(true);
  void place();
}

function close(): void {
  if (!open.value) return;
  open.value = false;
  listen(false);
}

function pick(index: number): void {
  const option = props.options[index];
  if (!option || option.disabled) return;
  close();
  if (option.value !== props.value) emit('change', option.value as Value);
}

function toggle(): void {
  if (open.value) close();
  else show();
}

function keydown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
    close();
    return;
  }
  const key = event.key;
  const letter = key.length === 1 && key !== ' ';
  if (!open.value) {
    if (letter) {
      const at = find(current.value + 1, 1, startsWith(key));
      if (at < 0) return;
      show(at);
    } else if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(key)) {
      if (!event.repeat) show();
    } else return;
  } else if (letter) activate(find(active.value + 1, 1, startsWith(key)));
  else if (key === 'ArrowDown') move(1);
  else if (key === 'ArrowUp') move(-1);
  else if (key === 'PageDown') page(1);
  else if (key === 'PageUp') page(-1);
  else if (key === 'Home') activate(find(0, 1));
  else if (key === 'End') activate(find(props.options.length - 1, -1));
  else if (key === 'Enter' || key === ' ') {
    if (!event.repeat) pick(active.value);
  } else if (key === 'Escape') close();
  else {
    if (key === 'Tab') close();
    return;
  }
  // The window or panel around must not act on a key the list took.
  event.preventDefault();
  event.stopPropagation();
}

watch(
  () => props.disabled,
  (disabled) => disabled && close(),
);
watch(
  () => props.options.map((option) => option.label).join('\n'),
  () => {
    if (!open.value) return;
    if (active.value >= props.options.length || props.options[active.value]?.disabled) {
      active.value = find(0, 1);
    }
    void place();
  },
);
onBeforeUnmount(() => {
  close();
  around?.removeEventListener('click', labelled);
});
</script>

<template>
  <button
    :id="id"
    ref="button"
    type="button"
    role="combobox"
    class="select"
    aria-haspopup="listbox"
    :aria-expanded="open"
    :aria-controls="open ? `${id}-list` : undefined"
    :aria-activedescendant="open && active >= 0 ? `${id}-${active}` : undefined"
    :disabled="disabled"
    :data-value="value ?? ''"
    @click="toggle"
    @keydown="keydown"
    @keyup.space.prevent
    @blur="close"
  >
    <span class="select-labels">
      <span class="select-label">{{ label }}</span>
      <!-- Holds the width of the longest choice. -->
      <span
        v-for="(option, index) in options"
        :key="index"
        class="select-sizer"
        aria-hidden="true"
        :data-label="option.label"
      />
    </span>
    <svg class="select-chevron" viewBox="0 0 10 6" aria-hidden="true">
      <path d="M1 1l4 4 4-4" />
    </svg>
    <Teleport v-if="open" :to="container">
      <div
        :id="`${id}-list`"
        ref="list"
        class="select-list"
        role="listbox"
        v-bind="naming"
        :style="position"
        @mousedown.prevent
      >
        <div
          v-for="(option, index) in options"
          :id="`${id}-${index}`"
          :key="index"
          role="option"
          :aria-selected="index === current"
          :aria-disabled="option.disabled || undefined"
          :class="{ active: index === active }"
          :data-value="option.value ?? ''"
          @mousemove="option.disabled || (active = index)"
          @click="pick(index)"
        >
          {{ option.label }}
        </div>
      </div>
    </Teleport>
  </button>
</template>

<!-- Not scoped, and one class each: a parent's rules for its field win. -->
<style>
.select {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 2px 8px;
  background: var(--field);
  text-align: left;
}
.select:hover:not(:disabled) {
  background: var(--hover);
}
.select-labels {
  display: grid;
  flex: 1;
  min-width: 0;
}
.select-labels > span {
  grid-area: 1 / 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.select-sizer {
  visibility: hidden;
  height: 0;
}
.select-sizer::after {
  content: attr(data-label);
}
.select-chevron {
  flex: none;
  width: 10px;
  height: 6px;
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.5;
}
.select-list {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 100;
  box-sizing: border-box;
  width: max-content;
  max-width: calc(100vw - 8px);
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--fg);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.5);
  font-family: var(--sans);
  font-size: var(--fs);
  font-weight: 400;
}
.select-list > [role='option'] {
  padding: 6px 10px 6px 26px;
  border-radius: 5px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.select-list > [aria-selected='true'] {
  position: relative;
  color: var(--fg-strong);
  font-weight: 600;
}
.select-list > [aria-selected='true']::before {
  content: '✓';
  content: '✓' / '';
  position: absolute;
  left: 9px;
}
.select-list > [aria-disabled='true'] {
  color: var(--muted-2);
  cursor: default;
}
.select-list > .active {
  background: var(--selected);
}
</style>
