<script setup lang="ts">
import { computed, onUnmounted, ref, toRef, watch } from 'vue';
import type { PendingPermission } from '@rucher/protocol';
import { contextGauge } from '../desk/context.ts';
import type { Desk, Target } from '../desk/store.ts';
import type { Launcher } from '../launch/store.ts';
import { readClipboardImage, readNativeImages, routeDrop } from '../platform/native-files.ts';
import { carriesFiles, droppedPaths } from '../references/paths.ts';
import type { References } from '../references/store.ts';
import { createReport } from '../report/store.ts';
import { type SlashCommand, slashCall } from '../shell/slash.ts';
import type { TreeSession } from '../tree/tree.ts';
import { vimStore } from '../ui/vim.ts';
import { activityLine, capabilitiesOf, contextOf, harnessIdOf } from './activity.ts';
import { harnessName, suggest } from './complete.ts';
import Composer from './Composer.vue';
import { type ComposerAction, composerAction, neighbour, type VimMode } from './composer.ts';
import {
  type Draft,
  draftLabel,
  landsHere,
  PUSH_NOTICE,
  stillWritten,
  takesBack,
} from './drafts.ts';
import {
  byteSize,
  clipboardImages,
  imageProblem,
  imageUrl,
  mergeImages,
  type PendingImage,
  readImage,
  toChatImages,
} from './images.ts';
import QueuedMessages from './QueuedMessages.vue';
import { type Chat, type Check, type SendMode, threadKey } from './store.ts';
import { type QueuedMessage, type Thread, unmarked } from './thread.ts';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  launcher: Launcher;
  references: References;
  commands?: readonly SlashCommand[] | undefined;
  session: TreeSession | null;
  target: Target | null;
  thread: Thread | undefined;
  targetName: string;
  recipient: string;
  interactive: boolean;
  served: boolean;
  running: boolean;
  permissions: readonly PendingPermission[];
  compacting: boolean;
  // Moves a terminal's session to the server; it throws when it cannot.
  attach: (written: Target) => Promise<void>;
}>();
const emit = defineEmits<{ sent: [] }>();
const state = props.desk.state;

const session = computed(() => props.session);
const target = computed(() => props.target);
const thread = computed(() => props.thread);
const targetName = computed(() => props.targetName);
const recipient = computed(() => props.recipient);
const interactive = computed(() => props.interactive);
const served = computed(() => props.served);
const running = computed(() => props.running);
const permissions = computed(() => props.permissions);
const compacting = computed(() => props.compacting);
const summary = computed(() => state.sessions.find((item) => item.id === session.value?.id));
const canWrite = computed(
  () => session.value?.can.message === true || session.value?.can.takeOver === true,
);
const failed = computed(() => session.value?.view?.turn === 'failed' && !running.value);
const agentNames = computed(() => session.value?.view?.agents.map((item) => item.name) ?? []);
const working = computed(() =>
  (state.snapshot?.runners ?? []).flatMap((item) =>
    item.session === session.value?.id && item.agent != null ? [item.agent] : [],
  ),
);

const composer = ref<InstanceType<typeof Composer> | null>(null);
function toggleVim(): void {
  vimStore.toggle();
  composer.value?.focus();
}

watch(
  () => (target.value ? threadKey(target.value) : undefined),
  (key) => {
    if (!key) return;
    composer.value?.insertMode();
    void props.chat.drafts.open(key);
  },
  { immediate: true },
);
const activity = computed(() =>
  activityLine(thread.value, running.value, permissions.value[0], compacting.value),
);
const gauge = computed(
  () => (target.value && contextOf(state, target.value.session, target.value.agent)) || undefined,
);
const compactWarning = computed(() =>
  gauge.value ? contextGauge(gauge.value, !running.value).warning : null,
);
const draft = toRef(props.chat.field, 'text');
const images = toRef(props.chat.field, 'images');
const imageNotice = ref<string | null>(null);
// Bumped when the pending images are emptied: a read begun before it is dropped.
let epoch = 0;
const reading: { bytes: number }[] = [];
const editorNotice = ref<string | null>(null);
const routeNotice = ref<string | null>(null);
let editorChord = false;
const placeholder = computed(() =>
  interactive.value
    ? `write to ${recipient.value} · Enter sends and moves this session to the server, for good`
    : `write to ${targetName.value} · @ for an agent · / for commands · Enter sends or queues · Ctrl+Enter steers`,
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

// An edit left unsaved goes to the drafts of its conversation.
async function leaveEdit(key: string): Promise<void> {
  if (!editing.value) return;
  const content = { text: draft.value, images: [...images.value] };
  const unchanged = stillWritten(editing.value.opened, {
    key,
    text: content.text,
    images: content.images.map((image) => image.id),
  });
  clearField();
  if (unchanged) return;
  if (content.text.trim() === '' && content.images.length === 0) return;
  if ((await props.chat.drafts.putBack(key, content)) === 'failed') {
    imageNotice.value = PUSH_NOTICE.failed;
    const held = props.chat.unsent.of(key);
    if (held) held.text ||= content.text;
  }
}
let unmounted = false;
onUnmounted(() => {
  unmounted = true;
  if (target.value) void leaveEdit(threadKey(target.value));
});

const draftList = computed(() =>
  target.value ? (props.chat.drafts.stacks[threadKey(target.value)] ?? []) : [],
);
const draftsOpen = ref(false);
const draftPick = ref<number | undefined>(undefined);
watch(
  () => draftList.value.length,
  (count) => {
    if (count === 0) draftsOpen.value = false;
  },
);
const draftLine = computed(() => {
  const count = draftList.value.length;
  return `${count} ${count === 1 ? 'draft' : 'drafts'} · Ctrl+S to reopen`;
});

const announcedDraft = computed(() => {
  if (!draftsOpen.value) return '';
  const at = draftList.value.findIndex((each) => each.id === draftPick.value);
  const item = draftList.value[at];
  return item ? `${at + 1} of ${draftList.value.length}, draft: ${draftLabel(item)}` : '';
});

function toggleDrafts(): void {
  draftsOpen.value = !draftsOpen.value;
  draftPick.value = draftList.value.at(-1)?.id;
  pickedId.value = undefined;
}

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
  editing.value = null;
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
    const held = props.chat.unsent.of(key);
    const unchanged =
      held !== undefined &&
      stillWritten(
        { key, text: written.text, images: ids },
        { key, text: held.text, images: held.images.map((image) => image.id) },
      );
    if (result === 'saved') {
      if (!unchanged) return;
      if (target.value && threadKey(target.value) === key) clearField();
      else props.chat.unsent.drop(key, written.text, ids);
    } else if (result !== 'empty') imageNotice.value = PUSH_NOTICE[result];
    return;
  }
  if (draftsOpen.value) {
    draftsOpen.value = false;
    return;
  }
  const last = await props.chat.drafts.reopen(key);
  if (last === 'several') return toggleDrafts();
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

async function sendDraft(picked: Draft, mode: SendMode = 'queue'): Promise<void> {
  if (await pickDraft(picked)) await send(mode);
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

const queued = computed(() => thread.value?.queued ?? []);
// Only the session's own messages wait in a queue that can be rewritten and forced.
const ownQueue = computed(() => target.value !== null && target.value.agent === null);
// The queued message selected from the field, and the one being rewritten in it.
const pickedId = ref<string | undefined>(undefined);
const picked = computed(() => queued.value.find((each) => each.id === pickedId.value));
// `opened`: the field as it last matched the message.
const editing = ref<{
  id: string;
  hadImages: boolean;
  opened: Parameters<typeof stillWritten>[0];
} | null>(null);

watch(
  () => (target.value ? threadKey(target.value) : null),
  (key, left) => {
    if (left) void leaveEdit(left);
    if (key) props.chat.unsent.show(key);
    epoch++;
    imageNotice.value = null;
    routeNotice.value = null;
    pickedId.value = undefined;
    draftsOpen.value = false;
  },
  { immediate: true },
);

const empty = computed(() => draft.value === '' && images.value.length === 0);
watch(empty, (now) => {
  if (!now) pickedId.value = undefined;
});

function editable(row: QueuedMessage): boolean {
  return ownQueue.value && row.label === undefined && row.state === 'queued';
}

function edit(row: QueuedMessage): void {
  if (!editable(row)) return;
  pickedId.value = undefined;
  // Without the images, the text still ends with the server's mark for each.
  draft.value = row.images ? row.text : unmarked(row.text);
  images.value = (row.images ?? []).map((image) => ({
    ...image,
    id: crypto.randomUUID(),
    bytes: byteSize(image.data),
  }));
  editing.value = {
    id: row.id,
    hadImages: Boolean(row.images?.length),
    opened: {
      key: threadKey(target.value!),
      text: draft.value,
      images: images.value.map((image) => image.id),
    },
  };
}

function clearField(): void {
  editing.value = null;
  draft.value = '';
  images.value = [];
  imageNotice.value = null;
}

const GONE_NOTICE = 'That message left the queue: Enter sends this text as a new one.';

// The id of the message once rewritten.
async function save(): Promise<string | undefined> {
  const shown = target.value;
  const current = editing.value;
  if (!shown || !current || sending) return;
  const text = draft.value.trim();
  if (!text && images.value.length === 0 && !current.hadImages) return;
  const replaced = current.hadImages || images.value.length > 0;
  const sent = {
    key: threadKey(shown),
    text: draft.value,
    images: images.value.map((image) => image.id),
  };
  let result: 'saved' | 'gone' | 'failed' = 'gone';
  if (queued.value.some((each) => each.id === current.id)) {
    sending = true;
    result = await props.chat
      .edit(shown, current.id, text, replaced ? toChatImages(images.value) : undefined)
      .finally(() => (sending = false));
  }
  if (editing.value?.id !== current.id || result === 'failed') return;
  if (result === 'gone') {
    editing.value = null;
    routeNotice.value = GONE_NOTICE;
    return;
  }
  routeNotice.value = null;
  const now = {
    key: target.value ? threadKey(target.value) : null,
    text: draft.value,
    images: images.value.map((image) => image.id),
  };
  // What was written during the request is not saved yet: the edit stays open.
  if (!stillWritten(sent, now)) {
    editing.value = { id: current.id, hadImages: sent.images.length > 0, opened: sent };
    return;
  }
  clearField();
  return current.id;
}

function withdraw(id: string): void {
  if (target.value) void props.chat.withdraw(target.value, id);
}

// Ctrl+Enter: into the running turn, whatever it is pointed at.
async function steer(): Promise<void> {
  const shown = target.value;
  if (!shown || offline()) return;
  if (draftsOpen.value) {
    const item = draftList.value.find((each) => each.id === draftPick.value);
    if (item) await sendDraft(item, 'steer');
    return;
  }
  if (picked.value) {
    const { id, label } = picked.value;
    pickedId.value = undefined;
    if (ownQueue.value && label === undefined) await props.chat.force(shown, id);
  } else if (editing.value) {
    const id = await save();
    if (id) await props.chat.force(shown, id);
  } else if (!empty.value) {
    await send('steer');
  } else if (ownQueue.value && queued.value.length > 0) {
    // One already on its way goes first: forcing it again interrupts the turn.
    await props.chat.force(shown, queued.value.find((each) => each.state === 'forced')?.id);
  }
}

// The keys that do more than edit the text; the field keeps the focus throughout.
function claim(event: KeyboardEvent, vim: VimMode | null): ComposerAction | null {
  const drafting = draftsOpen.value;
  const action = composerAction(event, {
    vim,
    empty: empty.value,
    queued: queued.value.length,
    picking: drafting || picked.value !== undefined,
    editing: editing.value !== null,
  });
  if (!action || action === 'newline') return action;
  if (action === 'type') {
    pickedId.value = undefined;
    draftsOpen.value = false;
  } else if (action === 'submit') {
    void send();
  } else if (drafting) {
    void draftKey(action);
  } else if (action === 'previous' || action === 'next') {
    pickedId.value =
      neighbour(
        queued.value.map((each) => each.id),
        picked.value?.id,
        action === 'previous' ? -1 : 1,
      ) ?? undefined;
  } else if (action === 'leave') {
    if (picked.value) pickedId.value = undefined;
    else clearField();
  } else if (picked.value) {
    if (action === 'open') edit(picked.value);
    else withdraw(picked.value.id);
  }
  return action;
}

async function draftKey(action: ComposerAction): Promise<void> {
  const ids = draftList.value.map((each) => each.id);
  const current = draftList.value.find((each) => each.id === draftPick.value);
  if (action === 'leave') draftsOpen.value = false;
  else if (action === 'previous' || action === 'next') {
    const next = neighbour(ids, current?.id, action === 'previous' ? -1 : 1);
    if (next === null) draftsOpen.value = false;
    else draftPick.value = next;
  } else if (current && action === 'open') {
    await pickDraft(current);
  } else if (current && action === 'remove') {
    const at = ids.indexOf(current.id);
    await removeDraft(current);
    draftPick.value = draftList.value[Math.min(at, draftList.value.length - 1)]?.id;
  }
}

// Said after a send the lost connection held back, until it is open again.
const heldBack = ref(false);
function offline(): boolean {
  heldBack.value = state.connection !== 'open';
  return heldBack.value;
}

const CHECK_NOTES: Record<Check['state'], string> = {
  checking: 'Connection lost while sending: checking whether the server has this message',
  missing: 'Connection lost while sending, and the server does not show this message',
  unknown:
    'Connection lost while sending: this message may have been sent, look before sending again',
};
const checks = computed(() => {
  const key = target.value && threadKey(target.value);
  return Object.entries(props.chat.checks)
    .filter(([, check]) => check.key === key)
    .map(([id, { state: at, text }]) => ({ id, note: CHECK_NOTES[at], text: text || '[image]' }));
});

// From Enter until the text leaves the composer: attaching or a command may take a while.
let sending = false;

async function send(mode: SendMode = 'queue'): Promise<void> {
  const shown = target.value;
  if (!shown || !canWrite.value || sending || offline()) return;
  if (editing.value) return void save();
  const key = threadKey(shown);
  const here = () => target.value !== null && threadKey(target.value) === key;
  const call = slashCall(draft.value, props.commands ?? []);
  routeNotice.value = call?.type === 'notice' ? call.text : null;
  if (call?.type === 'notice') return;
  if (call && !call.command.routed) {
    const typed = draft.value;
    sending = true;
    const notice = await call.command.run(call.args).finally(() => (sending = false));
    if (!notice) props.chat.unsent.drop(key, typed);
    else if (here()) routeNotice.value = notice;
    return;
  }
  const moves = session.value!.can.takeOver;
  // A terminal session's agents are its terminal's: only its main moves to the server.
  const from = moves ? { session: shown.session, agent: null } : shown;
  const text = draft.value;
  const pending = images.value;
  const sent = pending.map((image) => image.id);
  let left = false;
  sending = true;
  try {
    const result = await props.chat.submit(from, text, {
      agents: agentNames.value,
      workspace: summary.value?.workspace ?? null,
      working: working.value,
      images: toChatImages(pending),
      launcher: props.launcher,
      mode,
      ...(moves ? { mainOnly: true, attach: () => props.attach(shown) } : {}),
      beforeSend() {
        left = true;
        sending = false;
        props.chat.unsent.drop(key, text, sent);
        if (!here()) return;
        emit('sent');
        imageNotice.value = null;
      },
    });
    if (result === 'launched') {
      props.chat.unsent.drop(key, text);
      if (here()) routeNotice.value = null;
    } else if (result === 'failed') {
      const now = { key: target.value ? threadKey(target.value) : null, text: draft.value };
      if (
        !unmounted &&
        !editing.value &&
        takesBack(threadKey(from), now) &&
        mergeImages(pending, images.value).dropped === 0
      ) {
        draft.value = text;
        restoreImages(pending);
      } else await props.chat.keepUnsent(from, { text, images: pending });
    }
  } finally {
    // Another send may have begun since this one left.
    if (!left) sending = false;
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
      const written = target.value && threadKey(target.value);
      void props.desk.platform
        .editText(draft.value)
        .then((edited) => {
          const held = written ? props.chat.unsent.of(written) : undefined;
          if (edited !== null && held) held.text = edited;
        })
        .catch((error: unknown) => {
          editorNotice.value = String((error as Error)?.message ?? error);
        });
    }
  } else {
    editorChord = false;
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

const queueNote = computed(() => (running.value ? `(${targetName.value} working)` : null));

function stop(): void {
  if (target.value) void props.chat.interrupt(target.value);
}
</script>

<template>
  <p v-if="editorNotice" class="hint" role="status" data-testid="editor-notice">
    {{ editorNotice }}
  </p>
  <p
    v-if="heldBack && state.connection !== 'open'"
    class="hint"
    role="status"
    data-testid="offline"
  >
    Not connected to a Rucher server: what you wrote is kept, send it once it is back.
  </p>
  <p v-for="check in checks" :key="check.id" class="hint check" role="status" data-testid="check">
    {{ check.note }}: {{ check.text }}
  </p>
  <p v-if="routeNotice" class="hint" role="status" data-testid="route-notice">
    {{ routeNotice }}
  </p>
  <p v-if="canWrite" class="queue" data-testid="queue">
    <span class="arrow">→ {{ recipient }}</span>
    <span v-if="compactWarning" class="warn" data-testid="compact-warning">
      · {{ compactWarning }}</span
    >
    <span v-if="queueNote"> · {{ queueNote }}</span>
    <span v-if="activity" class="act" role="status" data-testid="activity"> · {{ activity }}</span>
    <span v-else-if="failed" class="act failed" role="status" data-testid="activity">
      · ⚠ turn failed
    </span>
  </p>
  <QueuedMessages
    :messages="queued"
    :name="targetName"
    :session="ownQueue"
    :running="running"
    :picked="picked?.id"
    @withdraw="withdraw"
  />
  <button
    v-if="canWrite && draftList.length > 0"
    type="button"
    class="draft-line"
    data-testid="drafts-toggle"
    :aria-expanded="draftsOpen"
    @click="toggleDrafts"
  >
    {{ draftLine }}
  </button>
  <p class="sr" aria-live="polite" data-testid="draft-announced">{{ announcedDraft }}</p>
  <p v-if="editing" class="editing" role="status" data-testid="editing">
    Editing a queued message · Enter saves · Esc cancels
  </p>
  <p v-if="imageNotice" class="hint" role="status" data-testid="image-notice">
    {{ imageNotice }}
  </p>
  <form
    v-if="canWrite"
    class="composer"
    @submit.prevent="send()"
    @steer="steer"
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
      :conversation="target ? threadKey(target) : undefined"
      :label="`Message to ${recipient}`"
      :placeholder="placeholder"
      :suggest="suggestFor"
      :claim="claim"
      @keydown="key"
    />
    <ul v-if="draftsOpen && draftList.length > 0" class="drafts" data-testid="drafts">
      <li
        v-for="item in draftList"
        :key="item.id"
        :class="{ picked: item.id === draftPick }"
        :aria-current="item.id === draftPick ? 'true' : undefined"
        data-testid="draft"
      >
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
          :aria-label="editing ? 'Save the queued message' : `Send to ${recipient}`"
          aria-keyshortcuts="Enter"
          :disabled="(!draft.trim() && images.length === 0) || state.connection !== 'open'"
        >
          {{ editing ? 'Save' : 'Send' }} <kbd>Enter</kbd>
        </button>
      </span>
    </div>
  </form>
</template>

<style scoped>
.warn {
  color: var(--accent, #f59e0b);
}
.hint {
  margin: 0;
  padding: 0 14px;
  color: var(--danger, #f87171);
  font-size: var(--fs-s, 11px);
}
.check {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  border-color: var(--focus);
}
kbd {
  font-family: var(--mono);
  color: var(--muted, #9c9c96);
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
  border: 1px solid var(--border, #2c2e34);
  background: none;
  color: var(--fg-2, #c9c9c4);
  border-radius: 4px;
  padding: 1px 7px;
  font: inherit;
  font-size: var(--fs-s, 11px);
  cursor: pointer;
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
  padding: 0 4px;
  border-radius: 4px;
}
.drafts li.picked {
  background: var(--selected, #23242a);
}
.draft-line {
  align-self: flex-start;
  margin: 0 14px 4px;
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--muted, #9c9c96);
  font: inherit;
  font-size: var(--fs-s, 11px);
  cursor: pointer;
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.editing {
  margin: 0;
  padding: 0 14px 4px;
  color: var(--muted, #9c9c96);
  font-size: var(--fs-s, 11px);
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
.modes {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-s, 11px);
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
  background: var(--panel-2, #1c1d21);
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
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
