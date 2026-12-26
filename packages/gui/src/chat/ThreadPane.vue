<script setup lang="ts">
import {
  type ComponentPublicInstance,
  computed,
  inject,
  nextTick,
  onMounted,
  onUnmounted,
  provide,
  ref,
  watch,
} from 'vue';
import type { PendingPermission } from '@rucher/protocol';
import type { Desk, Target } from '../desk/store.ts';
import { isTyping } from '../shell/commands.ts';
import { treeOf } from '../tree/tree.ts';
import { OPEN_WINDOWS } from '../ui/windows.ts';
import { activityLine, canRun, workingRow } from './activity.ts';
import { FOLDS, threadFolds, useKeptSelection } from './folds.ts';
import { createFollow } from './follow.ts';
import NewMarker from './NewMarker.vue';
import {
  type Anchor,
  chunkSize,
  DEFAULT_ROW_PX,
  holdAnchor,
  MAX_CHUNK,
  rowPx,
  spacerPx,
  takeAnchor,
} from './paging.ts';
import { type Chat, threadKey } from './store.ts';
import {
  duration,
  keepRows,
  openCalls,
  type Received,
  receivedOf,
  type Thread,
  type ViewItem,
  visibleItems,
  workItems,
} from './thread.ts';
import ThreadItem from './ThreadItem.vue';
import { times } from './times.ts';
import { SAID_BELOW, type ToolCall } from './tools.ts';
import { useUnread } from './unread.ts';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  target: Target | null;
  thread: Thread | undefined;
  targetName: string;
  // The thread is an agent's, not the session's.
  agent: boolean;
  interactive: boolean;
  served: boolean;
  running: boolean;
  permissions: readonly PendingPermission[];
  compacting: boolean;
}>();
const emit = defineEmits<{ stop: [] }>();

const target = computed(() => props.target);
const thread = computed(() => props.thread);
const interactive = computed(() => props.interactive);
const permissions = computed(() => props.permissions);
const mode = computed(() => thread.value?.mode ?? 'messages');
// A read-only transcript has no stream toggle: it shows every line it holds.
const items = computed<ViewItem[]>((before) => {
  if (!thread.value) return [];
  const rows =
    interactive.value || thread.value.mode === 'full'
      ? workItems(thread.value.items)
      : visibleItems(thread.value);
  return keepRows(rows, before);
});
function waitingOn(tool: ToolCall): PendingPermission | undefined {
  return permissions.value.find((permission) => permission.toolCallId === tool.id);
}

const openIds = computed(() => (thread.value ? openCalls(thread.value) : new Set<string>()));
const session = computed(() =>
  treeOf(props.desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === props.target?.session),
);
function cut(tool: ToolCall): boolean {
  if (tool.status !== 'started') return false;
  if (!openIds.value.has(tool.id)) return true;
  return !canRun(tool, props, session.value, props.target?.agent ?? null);
}
// The call line says what is asked: the closing row does not say it again.
const saidAtCall = computed(() => {
  const asked = permissions.value[0]?.toolCallId;
  return items.value.some(
    (item) =>
      item.kind === 'work' &&
      item.tools.some((tool) => tool.id === asked && tool.status === 'started'),
  );
});

const received = (line: { id: string; received?: Received | undefined }) =>
  receivedOf(thread.value, line);

const activity = computed(() =>
  activityLine(thread.value, props.running, permissions.value[0], props.compacting),
);
const workRow = computed<ReturnType<typeof workingRow>>((before) => {
  const next = workingRow(props.running, permissions.value[0], props.compacting, thread.value);
  const same =
    next?.text === before?.text &&
    next?.since === before?.since &&
    next?.waiting === before?.waiting;
  return before && next && same ? before : next;
});
provide(
  SAID_BELOW,
  () => props.served && props.running && permissions.value.length === 0 && !props.compacting,
);

onUnmounted(times.watch());

// A step shorter than this shows no time.
const TIMED_FROM = 2;
const now = ref(Date.now());
let ticking: ReturnType<typeof setInterval> | undefined;
watch(
  () => workRow.value?.since,
  (since) => {
    clearInterval(ticking);
    now.value = Date.now();
    if (since !== undefined) ticking = setInterval(() => (now.value = Date.now()), 1000);
  },
  { immediate: true },
);
const elapsed = computed(() => {
  const since = workRow.value?.since;
  if (since === undefined) return null;
  const seconds = Math.floor((now.value - since) / 1000);
  return seconds < TIMED_FROM ? null : duration(seconds);
});
const scroller = ref<HTMLElement | null>(null);
let drawnMarker: HTMLElement | null = null;
// A separator that moves may be drawn before the old one goes: its removal is not told apart.
function keepMarker(drawn: unknown): void {
  if (drawn) drawnMarker = (drawn as ComponentPublicInstance).$el;
}
const markerElement = () => (drawnMarker?.isConnected ? drawnMarker : null);
const spacer = ref<HTMLElement | null>(null);
const follow = createFollow();
provide(FOLDS, () => threadFolds(target.value ? threadKey(target.value) : ''));
useKeptSelection(() => scroller.value);
// What an entry weighs in pixels, from the rows shown: the spacer of the entries not loaded.
const row = ref(DEFAULT_ROW_PX);
const spacerHeight = computed(() => spacerPx(thread.value?.start ?? null, row.value));
const spacerLabel = computed(() => {
  const current = thread.value;
  if (!current?.start) return '';
  return current.total === null
    ? `${current.start} earlier entries`
    : `${current.total - current.start} of ${current.total} entries shown`;
});
const SPACER_MARGIN = 800;
const MARKER_MARGIN = 40;
let paging: IntersectionObserver | undefined;
let observer: ResizeObserver | undefined;
let mutations: MutationObserver | undefined;
const windows = inject(OPEN_WINDOWS, null);
const unread = useUnread({
  seen: props.chat.seen,
  key: () => (target.value ? threadKey(target.value) : null),
  thread: () => thread.value,
  items: () => items.value,
  scroller,
  markerElement,
  rows,
  covered: () => !!windows && (windows.other() || (!props.agent && windows.modal())),
});
const { marker, fading, above } = unread;

function onScroll(event?: Event): void {
  const element = scroller.value;
  // An emptied thread reads as at its end: its scroll events say nothing of the reader.
  if (kept) return;
  // Only a line toggled in place sends a scroll of its own.
  if (element && event?.isTrusted === false) follow.toggled(element);
  else if (element) follow.scrolled(element);
  unread.look();
}

// A history read again empties the thread: a reader scrolled up keeps the distance to its end.
let kept: { key: string; fromEnd: number } | null = null;
// Set while older chunks load to find where the separator goes.
let seeking = false;
// Set while older chunks load to go to the start.
const rewinding = ref(false);

function toMarker(): void {
  rewinding.value = false;
  if (marker.value?.id === null) {
    seeking = true;
    void older();
    return;
  }
  seeking = false;
  const element = scroller.value;
  const line = markerElement();
  if (!element || !line) return;
  const offset = line.getBoundingClientRect().top - element.getBoundingClientRect().top;
  element.scrollTop += offset - MARKER_MARGIN;
  onScroll();
}

function toBottom(): void {
  const element = scroller.value;
  if (!element) return;
  element.scrollTo({ top: element.scrollHeight });
  follow.placed(element);
}

function toStart(): void {
  if (rewinding.value) {
    rewinding.value = false;
    return;
  }
  if (thread.value?.history !== 'loaded') return;
  seeking = false;
  if (thread.value.start) {
    rewinding.value = true;
    void older();
  } else atStart();
}

function atStart(): void {
  rewinding.value = false;
  const element = scroller.value;
  if (!element) return;
  element.scrollTop = 0;
  follow.toggled(element);
  unread.look();
}

function toEnd(): void {
  rewinding.value = false;
  seeking = false;
  follow.reset();
  toBottom();
}

const MOVE_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];
function moved(event?: Event): void {
  if (event instanceof KeyboardEvent && (!MOVE_KEYS.includes(event.key) || isTyping(event.target)))
    return;
  rewinding.value = false;
}
onMounted(() => window.addEventListener('keydown', moved, true));
onUnmounted(() => window.removeEventListener('keydown', moved, true));

watch(
  () => (target.value ? threadKey(target.value) : null),
  async () => {
    follow.reset();
    kept = null;
    seeking = false;
    rewinding.value = false;
    measuredFor = null;
    row.value = DEFAULT_ROW_PX;
    await nextTick();
    measure();
    await nextTick();
    toBottom();
  },
);
function rows(): HTMLElement[] {
  return scroller.value
    ? Array.from(scroller.value.querySelectorAll<HTMLElement>(':scope > .row'))
    : [];
}

function measure(): void {
  const shown = rows();
  if (shown.length === 0) return;
  const height =
    shown.at(-1)!.getBoundingClientRect().bottom - shown[0]!.getBoundingClientRect().top;
  row.value = rowPx(height, thread.value?.loaded ?? 0);
}

// The first layout of a loaded thread sets the average; later ones wait for a chunk, so the
// spacer does not move under a reader while rows stream in.
let measuredFor: string | null = null;
function measureOnce(): void {
  const key = target.value ? threadKey(target.value) : null;
  if (!key || measuredFor === key || thread.value?.history !== 'loaded') return;
  if (rows().length === 0) return;
  measuredFor = key;
  measure();
}

function spacerNear(): boolean {
  if (!scroller.value || !spacer.value) return false;
  const view = scroller.value.getBoundingClientRect();
  const box = spacer.value.getBoundingClientRect();
  return box.bottom > view.top - SPACER_MARGIN && box.top < view.bottom + SPACER_MARGIN;
}

// Two frames: with one, a wheel waits behind the next page and stops the loading late.
const painted = (): Promise<unknown> =>
  new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve))),
  );

// The previous chunk, sized to how far the reader dragged into the spacer; while the spacer is
// still near, the next one.
async function older(): Promise<void> {
  const element = scroller.value;
  const current = target.value;
  const key = current && threadKey(current);
  const before = thread.value?.start;
  if (!element || !current || !before || thread.value?.older === 'loading') return;
  const depth = (spacer.value?.offsetHeight ?? 0) - element.scrollTop;
  let anchor: Anchor | null = null;
  const limit = seeking || rewinding.value ? MAX_CHUNK : chunkSize(depth, row.value);
  await props.chat.loadOlder(current, limit, () => {
    anchor = takeAnchor(element, rows());
  });
  await nextTick();
  measure();
  await nextTick();
  if (!target.value || threadKey(target.value) !== key || scroller.value !== element) return;
  if (!follow.follows()) holdAnchor(element, anchor);
  const start = thread.value?.start ?? 0;
  if (seeking && marker.value?.id !== null) toMarker();
  else if (start >= before) seeking = false;
  if (rewinding.value && start === 0) atStart();
  // A page that brought nothing ends it.
  else if (start >= before) rewinding.value = false;
  // A frame between two pages: pages answered at once would hold back what stops them.
  else if (rewinding.value) await painted();
  if (start > 0 && start < before && (seeking || rewinding.value || spacerNear())) void older();
}

watch(
  () => thread.value?.history,
  async (history, before) => {
    if (history !== 'loaded') rewinding.value = false;
    const element = scroller.value;
    const key = target.value ? threadKey(target.value) : null;
    if (before === 'loaded' && element && key && !follow.follows()) {
      kept = { key, fromEnd: element.scrollHeight - element.scrollTop };
    }
    if (before !== 'loading' || history === 'loading') return;
    await nextTick();
    measure();
    await nextTick();
    requestAnimationFrame(() => {
      if (follow.follows()) toBottom();
      else if (element && kept?.key === key)
        element.scrollTop = element.scrollHeight - kept.fromEnd;
      kept = null;
      if (spacerNear()) void older();
    });
  },
);
watch(mode, async () => {
  await nextTick();
  measure();
});
watch(
  spacer,
  (element) => {
    paging?.disconnect();
    paging = undefined;
    if (!element || !scroller.value || typeof IntersectionObserver === 'undefined') return;
    paging = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void older();
      },
      { root: scroller.value, rootMargin: `${SPACER_MARGIN}px 0px` },
    );
    paging.observe(element);
  },
  { flush: 'post' },
);
watch(
  scroller,
  (element) => {
    observer?.disconnect();
    mutations?.disconnect();
    if (!element || typeof ResizeObserver === 'undefined') return;
    const sized = new ResizeObserver(() => {
      measureOnce();
      if (follow.follows()) toBottom();
      unread.look();
    });
    const watchChildren = (): void => {
      sized.disconnect();
      sized.observe(element);
      for (const child of Array.from(element.children)) sized.observe(child);
    };
    watchChildren();
    mutations = new MutationObserver(watchChildren);
    mutations.observe(element, { childList: true });
    observer = sized;
    measure();
    toBottom();
  },
  { flush: 'post' },
);
onUnmounted(() => {
  clearInterval(ticking);
  observer?.disconnect();
  mutations?.disconnect();
  paging?.disconnect();
});

// Text that grows is followed by the size observer, once it is laid out.
watch(
  [
    () => items.value.length,
    () => items.value.at(-1),
    () => {
      const last = items.value.at(-1);
      return last && 'at' in last ? last.at : undefined;
    },
    activity,
  ],
  async () => {
    const follows = follow.follows();
    await nextTick();
    if (follows) toBottom();
    unread.look();
  },
);

defineExpose({
  followBottom: () => {
    rewinding.value = false;
    follow.reset();
  },
});
</script>

<template>
  <div v-if="rewinding" class="jump">
    <span role="status" data-testid="thread-rewinding">Going to the start…</span>
  </div>
  <div v-else-if="above" class="jump">
    <button
      type="button"
      data-testid="new-jump"
      aria-label="Go to the new messages"
      @click="toMarker"
    >
      New ↑
    </button>
  </div>
  <ol
    ref="scroller"
    class="thread"
    :class="{ column: !agent }"
    tabindex="-1"
    role="log"
    aria-live="polite"
    :aria-label="`Thread of ${targetName}`"
    data-testid="thread"
    @scroll="onScroll"
    @wheel.passive="moved()"
    @touchstart.passive="moved()"
    @pointerdown="moved()"
    @jump-start="toStart"
    @jump-end="toEnd"
  >
    <li
      v-if="(thread?.start ?? 0) > 0"
      ref="spacer"
      class="spacer"
      :style="{ height: `${spacerHeight}px` }"
      data-testid="thread-spacer"
    >
      <span class="sr">{{ spacerLabel }}</span>
      <span v-if="thread?.older === 'loading'" class="older" data-testid="thread-older"
        >Loading earlier messages…</span
      >
    </li>
    <li v-if="thread?.history === 'loading'" class="loading">Loading the history…</li>
    <template v-for="(item, index) in items" :key="item.id">
      <NewMarker v-if="marker?.id === item.id" :ref="keepMarker" :fading="fading" />
      <ThreadItem
        :item="item"
        :waiting="waitingOn"
        :cut="cut"
        :received-of="received"
        :last="index === items.length - 1"
      />
    </template>
    <li
      v-if="served && workRow && (!saidAtCall || (running && !agent))"
      class="working"
      :class="{ waiting: workRow.waiting }"
      :aria-live="workRow.waiting ? 'polite' : 'off'"
      data-testid="thread-working"
    >
      <span v-if="!saidAtCall" class="said">
        <span class="work" :title="workRow.text">{{ workRow.text }}</span>
        <span v-if="elapsed" class="elapsed" aria-hidden="true">· {{ elapsed }}</span>
      </span>
      <button
        v-if="running && !agent"
        type="button"
        class="stop"
        data-testid="interrupt"
        :aria-label="`Stop ${targetName}`"
        aria-keyshortcuts="Alt+X"
        @click="emit('stop')"
      >
        Stop <kbd>Alt+X</kbd>
      </button>
    </li>
  </ol>
</template>

<style scoped>
.thread {
  flex: 1;
  overflow-y: auto;
  list-style: none;
  margin: 0;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: var(--fs-xl);
  background: var(--bg, #131417);
}
/* A line's outline and hover reach past its text. */
ol.thread:not(.column) {
  margin: 0 -10px;
  padding-left: 10px;
  padding-right: 10px;
}
.thread.column {
  padding: 14px max(var(--column-pad), (100% - var(--column) + 2 * var(--column-pad)) / 2) 16px;
}
.new-marker {
  margin: -7px 0;
}
.jump {
  position: relative;
  z-index: 1;
  height: 0;
  text-align: center;
}
.jump button,
.jump span {
  display: inline-block;
  margin-top: 8px;
  padding: 2px 10px;
  border: 1px solid var(--unread, #60a5fa);
  border-radius: 1em;
  background: var(--panel-2, #1c1d21);
  color: var(--unread, #60a5fa);
  font: inherit;
  font-size: var(--fs-s, 11px);
}
.jump button {
  cursor: pointer;
}
.loading {
  color: var(--muted, #9c9c96);
}
.spacer {
  flex: none;
  position: relative;
}
.older {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  text-align: center;
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.working {
  display: flex;
  gap: 10px;
  align-items: baseline;
  color: var(--muted);
}
.said {
  display: flex;
  gap: 0.5ch;
  min-width: 0;
}
.working .work {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.elapsed,
.stop {
  flex: none;
  white-space: nowrap;
}
/* What is asked is read whole. */
.working.waiting .work {
  white-space: normal;
  overflow-wrap: anywhere;
}
.working:not(.waiting) .work {
  animation: pulse 1.4s ease-in-out infinite;
}
.stop {
  padding: 0 8px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: none;
  color: var(--fg-2);
  font: inherit;
  font-size: var(--fs);
}
kbd {
  font-family: var(--mono);
  color: var(--muted);
}
.working.waiting .work {
  color: var(--accent, #f59e0b);
}
@keyframes pulse {
  50% {
    opacity: 0.45;
  }
}
@media (prefers-reduced-motion: reduce) {
  .working .work {
    animation: none;
  }
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
