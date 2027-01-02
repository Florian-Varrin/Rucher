<script setup lang="ts">
import {
  type ComponentPublicInstance,
  computed,
  type ComputedRef,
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
import { TAIL, useDrawn } from './drawn.ts';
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
  withOutgoing,
  withoutReplaced,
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
// Kept by thread: a return to one builds nothing again.
const worked = new WeakMap<Thread, ComputedRef<ViewItem[]>>();
const written = new WeakMap<Thread, ComputedRef<ViewItem[]>>();
const items = computed<ViewItem[]>(() => {
  const current = thread.value;
  if (!current) return [];
  const all = interactive.value || current.mode === 'full';
  const views = all ? worked : written;
  let view = views.get(current);
  if (!view) {
    view = computed<ViewItem[]>((before) =>
      keepRows(
        all
          ? workItems(withOutgoing(current, withoutReplaced(current.items, current.replaced)))
          : visibleItems(current),
        before,
      ),
    );
    views.set(current, view);
  }
  return view.value;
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
const key = () => (target.value ? threadKey(target.value) : null);
const drawn = useDrawn({
  key,
  items: () => items.value,
  settled: () => thread.value?.history === 'loaded',
});
const from = drawn.from;
// A call, so that nothing narrows the phase across an await.
const isPlacing = () => drawn.phase.value === 'placing';
const shown = drawn.rows;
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
// What an entry and a row weigh in pixels, from the rows drawn: the spacer of those that are not.
const row = ref(DEFAULT_ROW_PX);
const drawnRow = ref(DEFAULT_ROW_PX);
const spaced = computed(() => (thread.value?.start ?? 0) > 0 || from.value > 0);
const spacerHeight = computed(
  () => spacerPx(thread.value?.start ?? null, row.value) + from.value * drawnRow.value,
);
const spacerLabel = computed(() => {
  const current = thread.value;
  const hidden = from.value ? `${from.value} earlier rows` : '';
  if (!current?.start) return hidden;
  const loaded =
    current.total === null
      ? `${current.start} earlier entries`
      : `${current.total - current.start} of ${current.total} entries shown`;
  return hidden ? `${hidden}, ${loaded}` : loaded;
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
  skipped: () => from.value,
  placing: () => isPlacing(),
  toEnd: () => drawn.phase.value === 'whole',
  covered: () => !!windows && (windows.other() || (!props.agent && windows.modal())),
});
const { marker, fading, above } = unread;

function onScroll(event?: Event): void {
  const element = scroller.value;
  // An emptied thread reads as at its end: its scroll events say nothing of the reader.
  if (kept || isPlacing()) return;
  // The end of the rows drawn is not the thread's: there is nothing to follow yet.
  if (element && drawn.phase.value === 'whole') {
    // Only a line toggled in place sends a scroll of its own.
    if (event?.isTrusted === false) follow.toggled(element);
    else follow.scrolled(element);
  }
  unread.look();
}

// A history read again empties the thread: a reader scrolled up keeps the distance to its end.
let kept: { key: string; fromEnd: number } | null = null;
// Set while older chunks load to find where the separator goes.
let seeking = false;
// Set while older chunks load to go to the start.
const rewinding = ref(false);

async function toMarker(): Promise<void> {
  rewinding.value = false;
  if (marker.value?.id === null) {
    seeking = true;
    void older();
    return;
  }
  seeking = false;
  const at = items.value.findIndex((item) => item.id === marker.value?.id);
  if (at >= 0 && at < from.value) {
    const turn = jumpTo(at);
    await nextTick();
    if (turn !== turns) return;
  }
  const element = scroller.value;
  const line = markerElement();
  if (element && line) await putAt(line, MARKER_MARGIN);
  else drawn.moved();
}

// Each placing has its turn: a later one, or a way back to the end, ends it.
let turns = 0;
function startPlacing(): number {
  drawn.moving();
  follow.leave();
  return ++turns;
}

// Rows removed would take the reader's selection with them.
function jumpTo(at: number): number {
  const turn = startPlacing();
  drawn.around(at);
  if (document.getSelection()?.isCollapsed === false) drawn.whole();
  return turn;
}

// Puts a row at that distance from the top, once enough rows are under it for the view to get
// there.
async function putAt(line: HTMLElement, offset: number): Promise<void> {
  const element = scroller.value;
  if (!element) return;
  const turn = startPlacing();
  const top = () => line.getBoundingClientRect().top - element.getBoundingClientRect().top;
  const short = () =>
    element.scrollHeight - element.scrollTop - top() < element.clientHeight - offset;
  while (drawn.unfinished.value && short()) {
    drawn.grow();
    await nextTick();
    if (turn !== turns) return;
  }
  element.scrollTop += top() - offset;
  await placed(element);
}

async function placed(element: HTMLElement): Promise<void> {
  drawn.moved();
  if (drawn.phase.value === 'partial') follow.placed(element);
  else follow.toggled(element);
  unread.look();
  await grow();
  await fill();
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

async function atStart(): Promise<void> {
  rewinding.value = false;
  if (from.value > 0) {
    const turn = jumpTo(0);
    await nextTick();
    if (turn !== turns) return;
  }
  const element = scroller.value;
  if (!element) return;
  element.scrollTop = 0;
  const first = rows()[0];
  if (first) {
    await putAt(first, first.getBoundingClientRect().top - element.getBoundingClientRect().top);
  }
}

function followEnd(): void {
  rewinding.value = false;
  follow.reset();
  if (drawn.phase.value !== 'whole') {
    turns++;
    drawn.end();
  }
}

async function toEnd(): Promise<void> {
  seeking = false;
  const redrawn = drawn.phase.value !== 'whole';
  followEnd();
  if (redrawn) await nextTick();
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

// Where each thread left above its end was read: a row and its distance to the top.
const places = new Map<string, { id: string; offset: number }>();
function leave(left: string): void {
  const element = scroller.value;
  // Left before it was put in place, it keeps the place it had.
  if (!element || kept || isPlacing()) return;
  const anchor = follow.follows() ? null : takeAnchor(element, rows());
  if (!anchor) places.delete(left);
  else {
    places.set(left, {
      id: (anchor.element as HTMLElement).dataset.id!,
      offset: anchor.top - element.getBoundingClientRect().top,
    });
  }
}

watch(key, async (now, left) => {
  if (left) leave(left);
  follow.reset();
  kept = null;
  seeking = false;
  rewinding.value = false;
  measuredFor = null;
  row.value = DEFAULT_ROW_PX;
  drawnRow.value = DEFAULT_ROW_PX;
  drawn.end();
  const turn = startPlacing();
  const place = now ? places.get(now) : undefined;
  const at = place ? items.value.findIndex((item) => item.id === place.id) : -1;
  if (at >= 0) drawn.around(at);
  else follow.reset();
  await nextTick();
  if (turn !== turns) return;
  measureOnce();
  await nextTick();
  if (turn !== turns) return;
  const line = at >= 0 ? rows().find((each) => each.dataset.id === place!.id) : undefined;
  if (line) return putAt(line, place!.offset);
  drawn.moved();
  toBottom();
  unread.look();
  await fill();
});

// What the drawn rows leave blank in view is drawn before the next frame.
async function cover(): Promise<void> {
  const element = scroller.value;
  const space = spacer.value;
  if (!element || !space || from.value === 0 || isPlacing()) return;
  if (space.getBoundingClientRect().bottom <= element.getBoundingClientRect().top) return;
  await drawEarlier();
  await cover();
}

// Then what is a scroll away, once the thread is shown.
async function fill(): Promise<void> {
  await cover();
  await painted();
  if (from.value > 0 && scroller.value?.clientHeight && spacerNear()) await earlier();
}

// Nothing of what is drawn above the reader is news to a screen reader.
const quiet = ref(false);
let hushes = 0;
async function hush(): Promise<void> {
  const mine = ++hushes;
  quiet.value = true;
  await painted();
  if (mine === hushes) quiet.value = false;
}

async function drawEarlier(): Promise<void> {
  const element = scroller.value;
  if (!element || from.value === 0) return;
  const depth = (spacer.value?.offsetHeight ?? 0) - element.scrollTop;
  const anchor = takeAnchor(element, rows());
  void hush();
  drawn.above(from.value - Math.ceil(Math.max(0, depth) / drawnRow.value) - TAIL);
  await nextTick();
  if (follow.follows()) toBottom();
  else holdAnchor(element, anchor);
}

// Rows not drawn yet come before those not loaded.
let drawing = false;
async function earlier(): Promise<void> {
  if (isPlacing()) return;
  if (from.value === 0) return older();
  if (drawing) return;
  drawing = true;
  do {
    await drawEarlier();
    await painted();
  } while (from.value > 0 && !isPlacing() && spacerNear());
  drawing = false;
  if (from.value === 0 && !isPlacing() && spacerNear()) void older();
}

async function grow(): Promise<void> {
  const turn = turns;
  while (drawn.phase.value === 'partial' && turn === turns) {
    void hush();
    await painted();
    if (turn !== turns) return;
    drawn.grow();
    await nextTick();
  }
  unread.look();
}

function rows(): HTMLElement[] {
  return scroller.value
    ? Array.from(scroller.value.querySelectorAll<HTMLElement>(':scope > .row'))
    : [];
}

function measure(): void {
  const lines = rows();
  if (lines.length === 0) return;
  const height =
    lines.at(-1)!.getBoundingClientRect().bottom - lines[0]!.getBoundingClientRect().top;
  drawnRow.value = rowPx(height, lines.length);
  row.value = rowPx(height, ((thread.value?.loaded ?? 0) * lines.length) / items.value.length);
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
  if (seeking && marker.value?.id !== null) void toMarker();
  else if (start >= before) seeking = false;
  if (rewinding.value && start === 0) void atStart();
  // A page that brought nothing ends it.
  else if (start >= before) rewinding.value = false;
  // A frame between two pages: pages answered at once would hold back what stops them.
  else if (rewinding.value) await painted();
  if (start > 0 && start < before && (seeking || rewinding.value)) void older();
  else if (start < before && spacerNear()) void earlier();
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
      void cover().then(() => {
        if (spacerNear()) void earlier();
      });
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
        if (entries.some((entry) => entry.isIntersecting)) void earlier();
      },
      { root: scroller.value, rootMargin: `${SPACER_MARGIN}px 0px` },
    );
    paging.observe(element);
  },
  { flush: 'post' },
);
watch(
  scroller,
  async (element) => {
    observer?.disconnect();
    mutations?.disconnect();
    if (!element || typeof ResizeObserver === 'undefined') return;
    const sized = new ResizeObserver(() => {
      if (follow.follows()) toBottom();
      // A frame later: both resize what is observed.
      requestAnimationFrame(() => {
        measureOnce();
        unread.look();
      });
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
    await nextTick();
    toBottom();
    void cover();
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

// The first line the reader sees: inside an unfolded block, what stays put is that line.
function readAt(element: HTMLElement): Anchor | null {
  const row = takeAnchor(element, rows());
  if (!row) return null;
  const lines = (row.element as HTMLElement).querySelectorAll<HTMLElement>(
    '[data-testid="line-detail"] :is(li, p, .event)',
  );
  return takeAnchor(element, [...lines]) ?? row;
}

// A job's block changes in place, maybe above what is read. A line is replaced by each update.
watch(
  () => items.value.flatMap((item) => (item.kind === 'job' && item.line.block ? [item.line] : [])),
  async (now, before) => {
    if (now.length === before.length && now.every((line, at) => line === before[at])) return;
    const element = scroller.value;
    if (!element || isPlacing()) return;
    const follows = follow.follows();
    const anchor = follows ? null : readAt(element);
    await nextTick();
    if (follows) return toBottom();
    holdAnchor(element, anchor);
    follow.placed(element);
  },
);

defineExpose({ followBottom: followEnd });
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
    :aria-live="quiet ? 'off' : 'polite'"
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
      v-if="spaced"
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
    <template v-for="(item, index) in shown" :key="item.id">
      <NewMarker v-if="marker?.id === item.id" :ref="keepMarker" :fading="fading" />
      <ThreadItem
        :item="item"
        :data-id="item.id"
        :waiting="waitingOn"
        :cut="cut"
        :received-of="received"
        :last="!drawn.unfinished.value && index === shown.length - 1"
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
