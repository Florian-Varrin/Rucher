<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import type { Launcher } from '../launch/store.ts';
import type { Desk, Target } from '../desk/store.ts';
import { carriesFiles, droppedPaths } from '../references/paths.ts';
import type { References } from '../references/store.ts';
import { treeOf } from '../tree/tree.ts';
import { contextGauge, statusLine } from '../desk/context.ts';
import { sessionState } from '../desk/status.ts';
import {
  activityLine,
  contextOf,
  capabilitiesOf,
  harnessIdOf,
  isCompacting,
  runnerOf,
  targetRuns,
  workingRow,
} from './activity.ts';
import { attachForMain } from './attach.ts';
import { type Draft, draftLabel, landsHere, PUSH_NOTICE, stillWritten } from './drafts.ts';
import { createFollow } from './follow.ts';
import {
  clipboardImages,
  imageProblem,
  imageUrl,
  mergeImages,
  type PendingImage,
  readImage,
  toChatImages,
} from './images.ts';
import { readClipboardImage, readNativeImages, routeDrop } from '../platform/native-files.ts';
import { gutterLabel } from './gutter.ts';
import { type Chat, threadKey } from './store.ts';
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
import { type StreamMode, type ViewItem, visibleItems, workItems } from './thread.ts';
import { useUnread } from './unread.ts';
import { createReport } from '../report/store.ts';
import { type SlashCommand, slashCall } from '../shell/slash.ts';
import { harnessName, suggest } from './complete.ts';
import Composer from './Composer.vue';
import NewMarker from './NewMarker.vue';
import { vimStore } from '../ui/vim.ts';
import type { VimMode } from './composer.ts';
import ReferencesPanel from '../references/References.vue';
import QueuedMessages from './QueuedMessages.vue';
import ThreadItem from './ThreadItem.vue';
import type { ToolCall } from './tools.ts';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  launcher: Launcher;
  references: References;
  // What `/` offers on top of the harness's own commands.
  commands?: readonly SlashCommand[] | undefined;
}>();
const emit = defineEmits<{ palette: []; agent: [name: string] }>();
const state = props.desk.state;

const session = computed(() => {
  const selected = state.selected;
  if (!selected) return null;
  for (const workspace of treeOf(state)) {
    const found = workspace.sessions.find((item) => item.id === selected.session);
    if (found) return found;
  }
  return null;
});
const agent = computed(() => {
  const name = state.selected?.agent;
  return name ? (session.value?.view?.agents.find((item) => item.name === name) ?? null) : null;
});
const target = computed<Target | null>(() =>
  session.value ? { session: session.value.id, agent: agent.value?.name ?? null } : null,
);
const sessionName = computed(() => session.value?.name ?? '');
const targetName = computed(() => agent.value?.name ?? sessionName.value);
const served = computed(() => session.value?.served === true);
const interactive = computed(() => session.value !== null && session.value.served !== true);
const summary = computed(() =>
  props.desk.state.sessions.find((item) => item.id === session.value?.id),
);
const run = computed(() => {
  if (agent.value) return agent.value.runTag;
  return session.value?.view?.runTag ?? summary.value?.runTag ?? null;
});
const archived = computed(() => session.value?.age === 'archived');
const dormant = computed(() => session.value?.age === 'dormant');
const detached = computed(() => session.value?.can.resume === true);
const canWrite = computed(
  () => session.value?.can.message === true || session.value?.can.takeOver === true,
);
const recipient = computed(() => (interactive.value ? sessionName.value : targetName.value));
const thread = computed(() =>
  target.value ? props.chat.threads[threadKey(target.value)] : undefined,
);
const mode = computed(() => thread.value?.mode ?? 'messages');
// A read-only transcript has no stream toggle: it shows every line it holds.
const items = computed<ViewItem[]>(() => {
  if (!thread.value) return [];
  return interactive.value || thread.value.mode === 'full'
    ? workItems(thread.value.items)
    : visibleItems(thread.value);
});
const runner = computed(() =>
  target.value ? runnerOf(state, target.value.session, target.value.agent) : undefined,
);
const permissions = computed(() => runner.value?.permissions ?? []);
// An agent's runner activity comes live with agent.status; the main's with the snapshot.
const running = computed(() =>
  target.value ? targetRuns(state, target.value.session, target.value.agent) : false,
);
const failed = computed(
  () => !agent.value && session.value?.view?.turn === 'failed' && !running.value,
);
const agentNames = computed(() => session.value?.view?.agents.map((item) => item.name) ?? []);
const working = computed(() =>
  (state.snapshot?.runners ?? []).flatMap((item) =>
    item.session === session.value?.id && item.agent != null ? [item.agent] : [],
  ),
);

const composer = ref<InstanceType<typeof Composer> | null>(null);
const vimMode = ref<VimMode>('insert');
function toggleVim(): void {
  vimStore.toggle();
  composer.value?.focus();
}

watch(
  () => (session.value && target.value ? threadKey(target.value) : undefined),
  (key) => {
    if (key && target.value) {
      composer.value?.insertMode();
      props.chat.thread(target.value);
      void props.chat.open(target.value);
      void props.chat.drafts.open(key);
    }
  },
  { immediate: true },
);
watch(
  () => (interactive.value && target.value ? threadKey(target.value) : null),
  () => props.chat.follow(interactive.value ? target.value : null),
  { immediate: true },
);
onUnmounted(() => props.chat.follow(null));

function waitingOn(tool: ToolCall): boolean {
  return permissions.value.some((permission) => permission.toolCallId === tool.id);
}

const compacting = computed(
  () =>
    thread.value?.compactAsked === true ||
    (target.value !== null && isCompacting(state, target.value.session, target.value.agent)),
);
const activity = computed(() =>
  activityLine(thread.value, running.value, permissions.value[0], compacting.value),
);
const workRow = computed(() =>
  workingRow(thread.value, running.value, permissions.value[0], compacting.value),
);
const gauge = computed(
  () => (target.value && contextOf(state, target.value.session, target.value.agent)) || undefined,
);
const compactWarning = computed(() =>
  gauge.value ? contextGauge(gauge.value, !running.value).warning : null,
);
const status = computed(() => {
  const view = session.value?.view;
  return statusLine({
    model: agent.value ? agent.value.model : (view?.model ?? summary.value?.model),
    effort: agent.value ? agent.value.effort : (view?.effort ?? summary.value?.effort),
    gauge: gauge.value,
  });
});

const draft = ref('');
const images = ref<PendingImage[]>([]);
const imageNotice = ref<string | null>(null);
// Bumped when the pending images are emptied: a read begun before it is dropped.
let epoch = 0;
const reading: { bytes: number }[] = [];
const compactFocus = ref('');
const editorNotice = ref<string | null>(null);
const routeNotice = ref<string | null>(null);
const scroller = ref<HTMLElement | null>(null);
const spacer = ref<HTMLElement | null>(null);
const follow = createFollow();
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
let editorChord = false;
const placeholder = computed(() =>
  interactive.value
    ? `write to ${sessionName.value} · Ctrl+Enter sends and moves this session to the server, for good`
    : `write to ${targetName.value} · @ for an agent · / for commands · Ctrl+Enter sends`,
);
const canCompact = computed(() => served.value && runner.value?.compact === true);

const unread = useUnread({
  seen: props.chat.seen,
  key: () => (target.value ? threadKey(target.value) : null),
  thread: () => thread.value,
  items: () => items.value,
  scroller,
  rows,
});
const { marker, fading, above } = unread;

function onScroll(): void {
  if (scroller.value) follow.scrolled(scroller.value);
  unread.look();
}

// Set while older chunks load to find where the separator goes.
let seeking = false;

function toMarker(): void {
  if (marker.value?.id === null) {
    seeking = true;
    void older();
    return;
  }
  seeking = false;
  const element = scroller.value;
  const line = unread.markerElement();
  if (!element || !line) return;
  const offset = line.getBoundingClientRect().top - element.getBoundingClientRect().top;
  element.scrollTop += offset - MARKER_MARGIN;
  onScroll();
}

function toBottom(): void {
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight });
}

watch(
  () => (target.value ? threadKey(target.value) : null),
  async () => {
    follow.reset();
    seeking = false;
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
  const limit = seeking ? MAX_CHUNK : chunkSize(depth, row.value);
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
  if (start > 0 && start < before && (seeking || spacerNear())) void older();
}

watch(
  () => thread.value?.history,
  async (history, before) => {
    if (before !== 'loading' || history === 'loading') return;
    await nextTick();
    measure();
    await nextTick();
    requestAnimationFrame(() => {
      if (follow.follows()) toBottom();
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
  observer?.disconnect();
  mutations?.disconnect();
  paging?.disconnect();
});

watch(
  () => [
    items.value.length,
    items.value.at(-1),
    activity.value,
    JSON.stringify(items.value.at(-1)),
  ],
  async () => {
    const follows = follow.follows();
    await nextTick();
    if (follows) toBottom();
    unread.look();
  },
);

const imagesAccepted = computed(
  () =>
    (target.value &&
      (
        capabilitiesOf(state, target.value.session, target.value.agent) ??
        state.snapshot?.harnesses?.find((item) => item.id === summary.value?.harness)?.capabilities
      )?.images) === true,
);

async function paste(event: ClipboardEvent): Promise<void> {
  const files = clipboardImages(event.clipboardData);
  if (files.length === 0) return pasteNativeImage(event.clipboardData);
  if (!event.clipboardData?.getData('text/plain')) {
    event.preventDefault();
    event.stopPropagation();
  }
  if (!imagesAccepted.value) {
    if (!event.clipboardData?.getData('text/plain')) {
      imageNotice.value = `${targetName.value} cannot take images.`;
    }
    return;
  }
  imageNotice.value = null;
  const era = epoch;
  for (const file of files) {
    const problem = imageProblem([...images.value, ...reading], file);
    if (problem) {
      imageNotice.value = problem;
      return;
    }
    const slot = { bytes: file.size };
    reading.push(slot);
    try {
      const data = await readImage(file);
      if (era !== epoch) return;
      const late = imageProblem(images.value, file);
      if (late) {
        imageNotice.value = late;
        return;
      }
      images.value.push({
        id: crypto.randomUUID(),
        mediaType: file.type as PendingImage['mediaType'],
        data,
        bytes: file.size,
      });
    } catch (error) {
      if (era === epoch) imageNotice.value = (error as Error).message;
      return;
    } finally {
      reading.splice(reading.indexOf(slot), 1);
    }
  }
}

async function pasteNativeImage(pasted: DataTransfer | null): Promise<void> {
  if (!target.value) return;
  const era = epoch;
  const { image, notice } = await readClipboardImage(props.desk.platform, pasted);
  if (era !== epoch || (!image && !notice)) return;
  if (!imagesAccepted.value) {
    if (image) imageNotice.value = `${targetName.value} cannot take images.`;
    return;
  }
  imageNotice.value =
    notice ??
    (image &&
      imageProblem([...images.value, ...reading], { type: image.mediaType, size: image.bytes }));
  if (image && !imageNotice.value) images.value.push({ id: crypto.randomUUID(), ...image });
}

async function addNativeImages(paths: string[]): Promise<void> {
  if (!target.value || paths.length === 0) return;
  if (!imagesAccepted.value) {
    imageNotice.value = `${targetName.value} cannot take images.`;
    return;
  }
  const era = epoch;
  const { images: read, notice } = await readNativeImages(props.desk.platform, paths, images.value);
  if (era !== epoch) return;
  for (const image of read) images.value.push({ id: crypto.randomUUID(), ...image });
  imageNotice.value = notice;
}

async function pickImages(): Promise<void> {
  try {
    await addNativeImages((await props.desk.platform.pickFiles?.({ images: true })) ?? []);
  } catch (error) {
    imageNotice.value = String((error as Error)?.message ?? error);
  }
}

onUnmounted(
  props.desk.platform.onDrop?.((paths) => void addNativeImages(routeDrop(paths, false).images)) ??
    (() => {}),
);

function removeImage(id: string): void {
  images.value = images.value.filter((image) => image.id !== id);
  imageNotice.value = null;
}

watch(
  () => (target.value ? threadKey(target.value) : null),
  () => {
    epoch++;
    images.value = [];
    imageNotice.value = null;
    routeNotice.value = null;
  },
);

const draftList = computed(() =>
  target.value ? (props.chat.drafts.stacks[threadKey(target.value)] ?? []) : [],
);
const draftsOpen = ref(false);

// False when another conversation opened since the draft was taken: it is not shown there.
async function restoreDraft(key: string, restored: Draft): Promise<boolean> {
  const shown = target.value ? threadKey(target.value) : null;
  const { here, problem } = await landsHere(props.chat.drafts, key, shown, restored);
  if (!here) {
    if (problem) imageNotice.value = problem;
    return false;
  }
  draft.value = restored.text;
  images.value = restored.images;
  imageNotice.value = null;
  return true;
}

// Sets what is being written aside, or brings the last draft back when nothing is written.
async function keepDraft(): Promise<void> {
  if (!target.value) return;
  const key = threadKey(target.value);
  const written = { text: draft.value, images: images.value };
  if (written.text.trim() !== '' || written.images.length > 0) {
    const ids = written.images.map((image) => image.id);
    const result = await props.chat.drafts.push(key, written);
    const unchanged = stillWritten(
      { key, text: written.text, images: ids },
      {
        key: target.value ? threadKey(target.value) : null,
        text: draft.value,
        images: images.value.map((image) => image.id),
      },
    );
    if (result === 'saved') {
      if (unchanged) {
        draft.value = '';
        images.value = [];
        imageNotice.value = null;
      }
    } else if (result !== 'empty') imageNotice.value = PUSH_NOTICE[result];
    return;
  }
  const last = await props.chat.drafts.take(key);
  if (!last) return;
  if ('problem' in last) imageNotice.value = last.problem;
  else await restoreDraft(key, last.draft);
}

async function pickDraft(picked: Draft): Promise<boolean> {
  if (!target.value) return false;
  const key = threadKey(target.value);
  const result = await props.chat.drafts.swap(key, picked.id, {
    text: draft.value,
    images: images.value,
  });
  if ('draft' in result) {
    if (!(await restoreDraft(key, result.draft))) return false;
    draftsOpen.value = false;
    if (result.problem) imageNotice.value = result.problem;
    return !result.problem;
  }
  imageNotice.value = result.problem;
  return false;
}

async function removeDraft(picked: Draft): Promise<void> {
  if (!target.value) return;
  const problem = await props.chat.drafts.remove(threadKey(target.value), picked.id);
  if (problem) imageNotice.value = problem;
}

async function sendDraft(picked: Draft): Promise<void> {
  if (await pickDraft(picked)) await send();
}

function restoreImages(pending: PendingImage[]): void {
  const { kept, dropped } = mergeImages(pending, images.value);
  images.value = kept;
  if (dropped > 0)
    imageNotice.value = `${dropped} image(s) pasted meanwhile were left out: limits.`;
}

const report = createReport(props.desk);
const harness = computed(() => {
  const current = target.value;
  const id = served.value && current && harnessIdOf(state, current.session, current.agent);
  return id ? { id, target: current } : null;
});
const suggestFor = (text: string) =>
  suggest(text, {
    harness: harness.value && {
      name: harnessName(harness.value.id),
      commands: () => props.chat.commands(harness.value!.target, text === '/'),
    },
    commands: props.commands ?? [],
    kinds: props.launcher.state.kinds.map((kind) => kind.name),
    agents: served.value ? (session.value?.view?.agents ?? []) : [],
    waiting: session.value?.view?.waiting ?? [],
    async options(name) {
      if (!session.value) return [];
      return (await report.load(session.value.id, name))?.options ?? [];
    },
  });

// From Enter until the text leaves the composer: attaching or a command may take a while.
let sending = false;

async function send(): Promise<void> {
  const shown = target.value;
  if (!shown || !canWrite.value || sending) return;
  const call = slashCall(draft.value, props.commands ?? []);
  routeNotice.value = call?.type === 'notice' ? call.text : null;
  if (call?.type === 'notice') return;
  if (call && !call.command.routed) {
    const typed = draft.value;
    sending = true;
    const notice = await call.command.run(call.args).finally(() => (sending = false));
    if (notice) routeNotice.value = notice;
    else if (draft.value === typed) draft.value = '';
    return;
  }
  const moves = session.value!.can.takeOver;
  // A terminal session's agents are its terminal's: only its main moves to the server.
  const from = moves ? { session: shown.session, agent: null } : shown;
  const text = draft.value;
  const pending = images.value;
  const here = () => target.value !== null && threadKey(target.value) === threadKey(from);
  sending = true;
  try {
    const result = await props.chat.submit(from, text, {
      agents: agentNames.value,
      workspace: summary.value?.workspace ?? null,
      working: working.value,
      images: toChatImages(pending),
      launcher: props.launcher,
      ...(moves ? { mainOnly: true, attach: () => attachToServer(shown) } : {}),
      beforeSend() {
        sending = false;
        if (draft.value === text) draft.value = '';
        if (!here()) return;
        follow.reset();
        images.value = [];
        imageNotice.value = null;
      },
    });
    if (result === 'launched') {
      routeNotice.value = null;
      draft.value = '';
    } else if (result === 'failed' && here()) {
      if (!draft.value) draft.value = text;
      restoreImages(pending);
    }
  } finally {
    sending = false;
  }
}

function key(event: KeyboardEvent): void {
  if (event.key === 's' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    void keepDraft();
  } else if (event.key === 'x' && event.ctrlKey) {
    event.preventDefault();
    editorChord = true;
  } else if (editorChord && event.key === 'e' && event.ctrlKey) {
    event.preventDefault();
    editorChord = false;
    if (props.desk.platform.id === 'web') {
      editorNotice.value = 'The editor opens in the desktop app.';
    } else {
      void props.desk.platform
        .editText(draft.value)
        .then((edited) => {
          if (edited !== null) draft.value = edited;
        })
        .catch((error: unknown) => {
          editorNotice.value = String((error as Error)?.message ?? error);
        });
    }
  } else {
    editorChord = false;
  }
}

async function compact(): Promise<void> {
  if (!target.value) return;
  const focus = compactFocus.value.trim();
  compactFocus.value = '';
  await props.chat.compact(target.value, focus || undefined, running.value);
}

async function resume(): Promise<void> {
  if (!session.value) return;
  await props.desk.resumeSession(session.value.id);
}

const confirmTakeOver = ref(false);
const takeOverError = ref<string | null>(null);
watch(
  () => session.value?.id,
  () => {
    confirmTakeOver.value = false;
    takeOverError.value = null;
  },
);

async function takeOver(): Promise<void> {
  if (!session.value) return;
  if (!confirmTakeOver.value) {
    confirmTakeOver.value = true;
    return;
  }
  confirmTakeOver.value = false;
  await attachToServer({ session: session.value.id, agent: null }).catch(() => {});
}

async function attachToServer(written: Target): Promise<void> {
  try {
    await attachForMain(props.desk, written, () => target.value);
    takeOverError.value = null;
  } catch (error) {
    if (session.value?.id === written.session) takeOverError.value = (error as Error).message;
    throw error;
  }
}

function drop(event: DragEvent): void {
  if (!event.dataTransfer) return;
  event.preventDefault();
  const { paths, unnamed } = droppedPaths(event.dataTransfer);
  if (paths.length > 0) void props.references.add(paths);
  else if (unnamed > 0) {
    props.references.fail(
      'The browser gives no path for a dropped file: type its absolute path below.',
    );
  }
}

function over(event: DragEvent): void {
  if (carriesFiles(event.dataTransfer)) event.preventDefault();
}

type Popover = 'brief' | 'references' | 'menu';
const popover = ref<Popover | null>(null);
const brief = ref<MethodResult<'agent.context'> | null>(null);

watch(
  () => (state.selected?.agent ? [state.selected.session, state.selected.agent] : null),
  async (selected) => {
    brief.value = null;
    if (!selected) return;
    try {
      const loaded = await props.desk.agentContext(selected[0]!, selected[1]!);
      const current = state.selected;
      if (current?.session === selected[0] && current?.agent === selected[1]) brief.value = loaded;
    } catch {
      brief.value = null;
    }
  },
  { immediate: true },
);

function toggle(which: Popover): void {
  confirmDrop.value = false;
  popover.value = popover.value === which ? null : which;
}

function back(): void {
  if (session.value) props.desk.select({ session: session.value.id, agent: null });
}

const briefId = computed(
  () =>
    thread.value?.items.find((item) => item.kind === 'message' && item.role === 'user')?.id ?? null,
);

function label(index: number): string {
  const item = items.value[index]!;
  return gutterLabel(item, targetName.value, agent.value !== null, item.id === briefId.value);
}

const queueNote = computed(() => (running.value ? `(${targetName.value} working)` : null));

function withdraw(id: string): void {
  if (target.value) void props.chat.withdraw(target.value, id);
}

function closePopover(event: KeyboardEvent): void {
  if (popover.value === null) return;
  event.preventDefault();
  popover.value = null;
}

function openPalette(): void {
  popover.value = null;
  emit('palette');
}

const confirmDrop = ref(false);

async function dropAgent(): Promise<void> {
  const current = target.value;
  if (!current?.agent || !served.value) return;
  if (!confirmDrop.value) {
    confirmDrop.value = true;
    return;
  }
  confirmDrop.value = false;
  popover.value = null;
  try {
    await props.desk.closeAgent(current.session, current.agent);
    back();
  } catch (error) {
    routeNotice.value = String((error as Error)?.message ?? error);
  }
}

watch(
  () => (target.value ? threadKey(target.value) : null),
  () => {
    popover.value = null;
    confirmDrop.value = false;
  },
);

function stop(): void {
  if (target.value) void props.chat.interrupt(target.value);
}

function setMode(mode: StreamMode): void {
  if (target.value) props.chat.setMode(target.value, mode);
}
</script>

<template>
  <section class="chat" aria-labelledby="chat-title" data-testid="chat" @keydown.esc="closePopover">
    <header>
      <button
        v-if="agent"
        type="button"
        class="back"
        data-testid="chat-back"
        :title="sessionName"
        @click="back"
      >
        ← {{ sessionName }}
      </button>
      <h2 id="chat-title">
        <template v-if="session">
          <span class="target">{{ targetName }}</span>
          <span v-if="agent" class="kind">{{ agent.kind }}</span>
          <span v-if="run" class="run" data-testid="chat-run">{{ run }}</span>
          <span class="state" :class="session.activity" data-testid="chat-activity-state">{{
            sessionState(session)
          }}</span>
        </template>
        <template v-else>No session</template>
      </h2>
      <div v-if="session" class="head-tools">
        <div v-if="served && thread" class="modes" role="group" aria-label="Stream">
          <span class="label" aria-hidden="true">stream:</span>
          <button
            v-for="mode in ['messages', 'full'] as const"
            :key="mode"
            type="button"
            :aria-pressed="thread.mode === mode"
            :data-testid="`stream-${mode}`"
            @click="setMode(mode)"
          >
            {{ mode }}
          </button>
        </div>
        <div v-if="agent" class="pop">
          <button
            type="button"
            class="chip"
            :aria-expanded="popover === 'brief'"
            data-testid="agent-brief"
            @click="toggle('brief')"
          >
            brief
          </button>
          <div
            v-if="popover === 'brief'"
            class="popover wide brief"
            role="dialog"
            aria-label="Agent brief"
          >
            <p v-if="brief?.mission" data-testid="agent-mission">{{ brief.mission }}</p>
            <p v-else-if="brief?.task" data-testid="agent-mission">{{ brief.task }}</p>
            <p v-else class="muted">No brief.</p>
            <ul v-if="brief?.attachments.length" data-testid="agent-attachments">
              <li v-for="(part, index) in brief.attachments" :key="index">
                {{ part.title }}{{ part.bytes != null ? ` · ${part.bytes} B` : ''
                }}{{ part.missing ? ' · missing' : '' }}
              </li>
            </ul>
          </div>
        </div>
        <div class="pop">
          <button
            type="button"
            class="chip"
            :aria-expanded="popover === 'references'"
            data-testid="references-open"
            @click="toggle('references')"
          >
            ref · {{ references.state.references.length }}
          </button>
          <div v-show="popover === 'references'" class="popover wide">
            <ReferencesPanel :desk="desk" :references="references" :launcher="launcher" />
          </div>
        </div>
        <div class="pop">
          <button
            type="button"
            class="chip"
            aria-label="More"
            :aria-expanded="popover === 'menu'"
            data-testid="chat-menu"
            @click="toggle('menu')"
          >
            ⋯
          </button>
          <div v-show="popover === 'menu'" class="popover menu" role="menu">
            <button type="button" role="menuitem" @click="openPalette">
              Command palette <kbd>ctrl+k</kbd>
            </button>
            <button
              v-if="canCompact"
              type="button"
              role="menuitem"
              data-testid="compact"
              :aria-label="`Compact ${targetName}`"
              :disabled="state.connection !== 'open' || compacting"
              @click="compact"
            >
              {{ compacting ? 'Compacting…' : 'Compact' }}
            </button>
            <input
              v-if="canCompact"
              v-model="compactFocus"
              class="focus"
              data-testid="compact-focus"
              placeholder="Compact focus"
              aria-label="Optional compact focus"
            />
            <button
              v-if="agent && served"
              type="button"
              role="menuitem"
              class="danger"
              data-testid="drop-agent"
              @click="dropAgent"
            >
              {{ confirmDrop ? 'Confirm: drop this agent' : 'Drop this agent' }}
            </button>
          </div>
        </div>
      </div>
    </header>

    <div v-if="!session" class="empty">Pick a session in the tree.</div>
    <p v-else-if="archived" class="empty" data-testid="chat-archived">
      Archived: cleaned, cannot be resumed.
    </p>
    <template v-else>
      <p v-if="interactive" class="empty" data-testid="chat-interactive">
        This session belongs to a terminal.
        <template v-if="!session.can.takeOver">
          It is attached to that terminal: the transcript is read-only here.</template
        >
        <template v-else-if="state.connection === 'open'">
          It is detached: a message moves it to the server, for good.
          <button
            type="button"
            data-testid="take-over-session"
            @click="takeOver"
            @blur="confirmTakeOver = false"
          >
            {{ confirmTakeOver ? 'Confirm: attach to the server' : 'Attach to the server' }}
          </button>
        </template>
      </p>
      <p
        v-if="interactive && takeOverError"
        class="hint"
        role="alert"
        data-testid="take-over-error"
      >
        {{ takeOverError }}
      </p>
      <p v-if="detached" class="empty" data-testid="chat-detached">
        <template v-if="dormant">Dormant: resuming brings it back. </template>
        This server session is detached.
        <button type="button" data-testid="resume-session" @click="resume">Resume</button>
      </p>
      <div v-if="above" class="jump">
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
        role="log"
        aria-live="polite"
        :aria-label="`Thread of ${targetName}`"
        data-testid="thread"
        @scroll="onScroll"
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
          <NewMarker v-if="marker?.id === item.id" :fading="fading" />
          <ThreadItem
            :item="item"
            :label="label(index)"
            :waiting="waitingOn"
            @agent="(name) => emit('agent', name)"
          />
        </template>
        <li
          v-if="served && workRow"
          class="working"
          :class="{ waiting: workRow.waiting }"
          data-testid="thread-working"
        >
          <span class="gutter" :title="targetName">{{ targetName }}</span>
          <span class="work">{{ workRow.text }}</span>
        </li>
      </ol>
      <slot v-if="served" name="dock" />
      <p v-if="editorNotice" class="hint" role="status" data-testid="editor-notice">
        {{ editorNotice }}
      </p>
      <p v-if="routeNotice" class="hint" role="status" data-testid="route-notice">
        {{ routeNotice }}
      </p>
      <p v-if="canWrite" class="queue" data-testid="queue">
        <span class="arrow">→ {{ recipient }}</span>
        <span v-if="status" data-testid="status-line"> · {{ status }}</span>
        <span v-if="compactWarning" class="warn" data-testid="compact-warning">
          · {{ compactWarning }}</span
        >
        <span v-if="queueNote"> · {{ queueNote }}</span>
        <span v-if="activity" class="act" role="status" data-testid="activity">
          · {{ activity }}</span
        >
        <span v-else-if="failed" class="act failed" role="status" data-testid="activity">
          · ⚠ turn failed
        </span>
      </p>
      <QueuedMessages :messages="thread?.queued ?? []" :name="targetName" @withdraw="withdraw" />
      <p v-if="imageNotice" class="hint" role="status" data-testid="image-notice">
        {{ imageNotice }}
      </p>
      <form
        v-if="canWrite"
        class="composer"
        @submit.prevent="send"
        @dragover="over"
        @drop="drop"
        @paste.capture="paste"
      >
        <ul v-if="images.length > 0" class="chips" data-testid="image-chips">
          <li v-for="image in images" :key="image.id" class="chip">
            <img :src="imageUrl(image)" alt="pasted image" />
            <button
              type="button"
              aria-label="Remove image"
              data-testid="image-remove"
              @click="removeImage(image.id)"
            >
              ×
            </button>
          </li>
        </ul>
        <Composer
          ref="composer"
          v-model="draft"
          :vim="vimStore.on"
          :label="`Message to ${recipient}`"
          :placeholder="placeholder"
          :suggest="suggestFor"
          :disabled="state.connection !== 'open'"
          @mode="vimMode = $event"
          @keydown="key"
        />
        <ul v-if="draftsOpen && draftList.length > 0" class="drafts" data-testid="drafts">
          <li v-for="item in draftList" :key="item.id" data-testid="draft">
            <span class="label">{{ draftLabel(item) }}</span>
            <button type="button" data-testid="draft-edit" @click="pickDraft(item)">Edit</button>
            <button
              type="button"
              data-testid="draft-send"
              :disabled="state.connection !== 'open'"
              @click="sendDraft(item)"
            >
              Send
            </button>
            <button
              type="button"
              data-testid="draft-delete"
              :aria-label="`Delete draft: ${draftLabel(item)}`"
              @click="removeDraft(item)"
            >
              ×
            </button>
          </li>
        </ul>
        <div class="foot">
          <span class="modes">
            <button
              type="button"
              class="vim-toggle"
              data-testid="vim-toggle"
              :aria-pressed="vimStore.on"
              title="Vim mode: Esc for normal mode, Esc again to leave the composer"
              @click="toggleVim"
            >
              vim
            </button>
            <span v-if="vimStore.on" class="vim" data-testid="vim-mode">{{
              vimMode.toUpperCase()
            }}</span>
            <button
              v-if="draftList.length > 0"
              type="button"
              class="vim-toggle"
              data-testid="drafts-toggle"
              :aria-expanded="draftsOpen"
              title="Drafts set aside with Ctrl+S"
              @click="draftsOpen = !draftsOpen"
            >
              drafts {{ draftList.length }}
            </button>
            <button
              v-if="desk.platform.id === 'tauri' && imagesAccepted"
              type="button"
              class="vim-toggle"
              data-testid="pick-image"
              title="Attach images from disk"
              @click="pickImages"
            >
              image
            </button>
          </span>
          <span class="actions">
            <button
              v-if="running"
              type="button"
              class="stop"
              data-testid="interrupt"
              :aria-label="`Stop ${targetName}`"
              aria-keyshortcuts="Alt+X"
              @click="stop"
            >
              Stop <kbd>Alt+X</kbd>
            </button>
            <button
              type="submit"
              data-testid="send"
              :aria-label="`Send to ${recipient}`"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              :disabled="(!draft.trim() && images.length === 0) || state.connection !== 'open'"
            >
              Send <kbd>Ctrl+Enter</kbd>
            </button>
          </span>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  font-size: var(--fs, 12px);
  color: var(--fg, #e6e6e3);
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border, #2c2e34);
  background: var(--panel, #17181b);
}
h2 {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: var(--fs-l, 13px);
  font-weight: 600;
  min-width: 0;
}
.target {
  font-family: var(--mono);
}
.kind,
.state {
  font-size: var(--fs-s, 11px);
  font-weight: normal;
  color: var(--muted, #9c9c96);
}
.state.waiting {
  color: var(--warning, #f59e0b);
}
.run {
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  font-weight: normal;
  color: var(--muted, #9c9c96);
}
.back {
  all: unset;
  cursor: pointer;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  color: var(--accent, #f59e0b);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.head-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.modes {
  display: flex;
  gap: 2px;
  align-items: center;
  font-size: var(--fs-s, 11px);
}
.modes .label {
  color: var(--muted, #9c9c96);
  margin-right: 4px;
}
.modes button,
.chip {
  border: 1px solid var(--border, #2c2e34);
  background: none;
  color: var(--fg-2, #c9c9c4);
  border-radius: 4px;
  padding: 1px 7px;
  font: inherit;
  font-size: var(--fs-s, 11px);
  cursor: pointer;
}
.modes button[aria-pressed='true'],
.chip[aria-expanded='true'] {
  background: var(--panel-2, #1c1d21);
  border-color: var(--accent, #f59e0b);
  color: var(--fg, #e6e6e3);
}
.warn {
  color: var(--accent, #f59e0b);
}
.pop {
  position: relative;
}
.popover {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 5;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--panel-2, #1c1d21);
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 6px;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.5);
}
.popover.wide {
  width: 360px;
  font-family: var(--sans);
  padding: 0;
}
.brief {
  gap: 6px;
  padding: 8px;
  font-family: var(--sans);
  font-size: var(--fs, 12px);
  max-height: 50vh;
  overflow-y: auto;
}
.brief p {
  margin: 0;
  white-space: pre-wrap;
}
.brief ul {
  margin: 0;
  padding-left: 16px;
}
.brief .muted {
  color: var(--muted, #9c9c96);
}
.menu button {
  all: unset;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 4px 8px;
  border-radius: 4px;
  font-family: var(--sans);
  font-size: var(--fs, 12px);
}
.menu button:hover:not(:disabled),
.menu button:focus-visible {
  background: var(--panel, #17181b);
}
.menu button:disabled {
  opacity: 0.5;
  cursor: default;
}
.menu .danger {
  color: var(--danger, #f87171);
}
kbd {
  font-family: var(--mono);
  color: var(--muted, #9c9c96);
}
.empty {
  padding: 2rem 1rem;
  color: var(--muted, #9c9c96);
}
.thread {
  flex: 1;
  overflow-y: auto;
  list-style: none;
  margin: 0;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: var(--fs-l, 13px);
  background: var(--bg, #131417);
}
.new-marker {
  margin: -6px 0;
}
.jump {
  position: relative;
  z-index: 1;
  height: 0;
  text-align: center;
}
.jump button {
  margin-top: 8px;
  padding: 2px 10px;
  border: 1px solid var(--unread, #60a5fa);
  border-radius: 1em;
  background: var(--panel-2, #1c1d21);
  color: var(--unread, #60a5fa);
  font: inherit;
  font-size: var(--fs-s, 11px);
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
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  column-gap: 14px;
  align-items: baseline;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
}
.working .gutter {
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.working .work {
  overflow-wrap: anywhere;
}
.working:not(.waiting) .work {
  animation: pulse 1.4s ease-in-out infinite;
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
.focus {
  font: inherit;
  color: inherit;
  background: var(--bg, #131417);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 4px;
  padding: 2px 6px;
}
.hint {
  margin: 0;
  padding: 0 14px;
  color: var(--danger, #f87171);
  font-size: var(--fs-s, 11px);
}
.queue {
  margin: 0;
  padding: 4px 14px;
  font-family: var(--mono);
  font-size: var(--fs-s, 11px);
  color: var(--muted, #9c9c96);
  border-top: 1px solid var(--border, #2c2e34);
}
.queue .arrow {
  color: var(--fg-2, #c9c9c4);
}
.queue .act.failed {
  color: var(--danger, #f87171);
}
.composer {
  margin: 0 14px 12px;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  background: var(--panel, #17181b);
}
.composer:focus-within {
  border-color: var(--accent, #f59e0b);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  padding: 6px 8px 0;
  list-style: none;
}
.chip {
  position: relative;
}
.chip img {
  display: block;
  height: 48px;
  max-width: 96px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid var(--border-strong, #3a3c43);
}
.chip button {
  position: absolute;
  top: -6px;
  right: -6px;
  width: 16px;
  height: 16px;
  padding: 0;
  line-height: 14px;
  border-radius: 50%;
  border: 1px solid var(--border-strong, #3a3c43);
  background: var(--panel, #17181b);
  color: inherit;
  cursor: pointer;
}
.drafts {
  margin: 0;
  padding: 4px 8px 0;
  list-style: none;
  max-height: 10rem;
  overflow-y: auto;
}
.drafts li {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.drafts .label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted, #9c9c96);
}
.drafts button {
  border: 1px solid var(--border-strong, #3a3c43);
  background: none;
  color: var(--fg-2, #c9c9c4);
  border-radius: 4px;
  padding: 0 8px;
  font: inherit;
  cursor: pointer;
}
.drafts button:disabled {
  opacity: 0.5;
  cursor: default;
}
.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px;
}
.vim {
  font-family: var(--mono);
  font-size: var(--fs-xs, 10px);
  letter-spacing: 0.06em;
  color: var(--muted, #9c9c96);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 3px;
  padding: 0 5px;
}
.modes {
  display: flex;
  align-items: center;
  gap: 6px;
}
.actions {
  display: flex;
  gap: 6px;
}
.foot .vim-toggle {
  padding: 0 6px;
  font-family: var(--mono);
  font-size: var(--fs-xs, 10px);
  color: var(--muted, #9c9c96);
  border-color: var(--border, #2c2e34);
}
.foot .vim-toggle[aria-pressed='true'] {
  color: var(--fg, #e6e6e3);
  border-color: var(--accent, #f59e0b);
}
.foot button {
  border: 1px solid var(--border-strong, #3a3c43);
  background: none;
  color: var(--fg-2, #c9c9c4);
  border-radius: 4px;
  padding: 2px 10px;
  font: inherit;
  cursor: pointer;
}
.foot button[type='submit']:not(:disabled) {
  background: var(--accent, #f59e0b);
  border-color: var(--accent, #f59e0b);
  color: #1a1204;
}
.foot button:disabled {
  opacity: 0.5;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--accent, #f59e0b);
  outline-offset: 1px;
}
</style>
