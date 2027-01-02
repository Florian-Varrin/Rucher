<script setup lang="ts">
import { computed, inject, nextTick, onUnmounted, ref, toRef, watch } from 'vue';
import { OPEN_WINDOWS } from '../ui/windows.ts';
import { parseChatInput, type SendMoment } from '@rucher/protocol';
import type { Desk, Target } from '../desk/store.ts';
import { digitRow, isAnswerKey } from '../item/series.ts';
import type { Launcher } from '../launch/store.ts';
import { readClipboardImage, readNativeImages, routeDrop } from '../platform/native-files.ts';
import { carriesFiles, droppedPaths } from '../references/paths.ts';
import type { References } from '../references/store.ts';
import {
  type ActionCall,
  actionCall,
  fullName,
  nothingToOffer,
  parseAction,
  type Registry,
  runAction,
  usage,
} from '../shell/actions.ts';
import type { CommandHost } from '../shell/commands.ts';
import type { TreeSession } from '../tree/tree.ts';
import { vimStore } from '../ui/vim.ts';
import { capabilitiesOf, harnessIdOf, runnerOf, targetRuns } from './activity.ts';
import { harnessName, suggest } from './complete.ts';
import Composer from './Composer.vue';
import { createPresetSend } from './preset-send.ts';
import { type ComposerAction, composerAction, neighbour, type VimMode } from './composer.ts';
import {
  type Draft,
  type DraftContent,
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
  mergeImages,
  type PendingImage,
  readImage,
  toChatImages,
} from './images.ts';
import { placeMarks, stripMarks, stripUnheld } from './marks.ts';
import QueuedMessages from './QueuedMessages.vue';
import { type Chat, type Check, type SendMode, threadKey, type ThreadTarget } from './store.ts';
import { queueOf, type QueuedMessage, type Thread, unmarked } from './thread.ts';

const props = defineProps<{
  desk: Desk;
  chat: Chat;
  launcher: Launcher;
  references: References;
  actions?: Registry<CommandHost> | undefined;
  session: TreeSession | null;
  target: Target | null;
  thread: Thread | undefined;
  targetName: string;
  // Whether an answer key may still be meant for what the composer replaced.
  guarded?: (() => boolean) | undefined;
  recipient: string;
  interactive: boolean;
  served: boolean;
  running: boolean;
  // An item holds the composer's place.
  itemOpen?: boolean;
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
const summary = computed(() => state.sessions.find((item) => item.id === session.value?.id));
const canWrite = computed(
  () => session.value?.can.message === true || session.value?.can.takeOver === true,
);
const failed = computed(() => session.value?.view?.turn === 'failed' && !running.value);
const failureSeen = ref(false);
watch([failed, () => session.value?.id], () => (failureSeen.value = false));
// An orchestrator goes with its job's title: two jobs are not mixed up.
const choices = computed(() => {
  const view = session.value?.view;
  return (view?.agents ?? []).map((agent) => ({
    ...agent,
    leads:
      agent.role === 'orchestrator'
        ? view!.jobs.find((job) => job.agents.includes(agent.name))?.title
        : undefined,
  }));
});
const agentNames = computed(() => session.value?.view?.agents.map((item) => item.name) ?? []);
const working = computed(() =>
  (state.snapshot?.runners ?? []).flatMap((item) =>
    item.session === session.value?.id && item.agent != null ? [item.agent] : [],
  ),
);

const composer = ref<InstanceType<typeof Composer> | null>(null);

watch(
  () => (target.value ? threadKey(target.value) : undefined),
  (key) => {
    if (!key) return;
    composer.value?.insertMode();
    void props.chat.drafts.open(key);
  },
  { immediate: true },
);
const draft = toRef(props.chat.field, 'text');
const images = toRef(props.chat.field, 'images');
// The number of the field's first mark.
const first = computed({
  get: () => props.chat.field.first ?? 1,
  set: (number) => (props.chat.field.first = number),
});
const imageNotice = ref<string | null>(null);
// Bumped when the pending images are emptied: a read begun before it is dropped.
let epoch = 0;
const reading: { bytes: number }[] = [];
const routeNotice = ref<string | null>(null);
// The line whose action waits for a second Enter.
const armed = ref<string | null>(null);
const placeholder = computed(() =>
  interactive.value ? 'Message the session' : 'Message the session, or @agent',
);
const imagesAccepted = computed(
  () =>
    (target.value &&
      (
        capabilitiesOf(state, target.value.session, target.value.agent) ??
        state.snapshot?.harnesses?.find((item) => item.id === summary.value?.harness)?.capabilities
      )?.images) === true,
);

const IMAGES_KEPT = 'The images stayed with the queued message.';

// Why no image can come in, if none can.
function refusal(): string | null {
  if (!imagesAccepted.value) return `${targetName.value} cannot take images.`;
  return editing.value?.unheld
    ? `${IMAGES_KEPT} An image added here would replace them: not taken.`
    : null;
}

// The field's text as a message of its own: without the marks of images it does not hold.
function ownText(): string {
  const unheld = editing.value?.unheld ?? 0;
  return unheld ? stripUnheld(draft.value, unheld, first.value) : draft.value;
}

// An image comes in at the cursor, as a mark.
function attach(image: PendingImage): void {
  if (composer.value) return composer.value.insertImage(image);
  images.value = [...images.value, image];
  draft.value = placeMarks(draft.value, images.value.length, first.value);
}

async function paste(event: ClipboardEvent): Promise<void> {
  const files = clipboardImages(event.clipboardData);
  if (files.length === 0) return pasteNativeImage(event.clipboardData);
  if (!event.clipboardData?.getData('text/plain')) {
    event.preventDefault();
    event.stopPropagation();
  }
  const refused = refusal();
  if (refused) {
    if (!event.clipboardData?.getData('text/plain')) imageNotice.value = refused;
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
      attach({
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
  const refused = refusal();
  if (refused) {
    if (image) imageNotice.value = refused;
    return;
  }
  imageNotice.value =
    notice ??
    (image &&
      imageProblem([...images.value, ...reading], { type: image.mediaType, size: image.bytes }));
  if (image && !imageNotice.value) attach({ id: crypto.randomUUID(), ...image });
}

async function addNativeImages(paths: string[]): Promise<void> {
  if (!target.value || paths.length === 0) return;
  const refused = refusal();
  if (refused) {
    imageNotice.value = refused;
    return;
  }
  const era = epoch;
  const { images: read, notice } = await readNativeImages(props.desk.platform, paths, images.value);
  if (era !== epoch) return;
  for (const image of read) attach({ id: crypto.randomUUID(), ...image });
  imageNotice.value = notice;
}

async function pickImages(): Promise<void> {
  try {
    await addNativeImages((await props.desk.platform.pickFiles?.({ images: true })) ?? []);
  } catch (error) {
    imageNotice.value = String((error as Error)?.message ?? error);
  }
}

const canPickImages = computed(
  () => canWrite.value && props.desk.platform.id === 'tauri' && imagesAccepted.value,
);
defineExpose({ pickImages, canPickImages });

const windows = inject(OPEN_WINDOWS, null);
onUnmounted(
  props.desk.platform.onDrop?.((paths, at) => {
    if (!windows?.takesDrops(at)) void addNativeImages(routeDrop(paths, false).images);
  }) ?? (() => {}),
);

// An edit left unsaved goes to the drafts of its conversation.
async function leaveEdit(key: string): Promise<void> {
  if (!editing.value) return;
  const content = { text: draft.value, images: [...images.value], first: first.value };
  const alone = ownText();
  const unchanged = stillWritten(editing.value.opened, {
    key,
    text: content.text,
    images: content.images.map((image) => image.id),
  });
  clearField();
  if (unchanged) return;
  const parted = alone !== content.text;
  content.text = alone;
  if (content.text.trim() === '' && content.images.length === 0) return;
  const result = await props.chat.drafts.putBack(key, content);
  // Said now: the change of conversation that left the edit has cleared the notices.
  if (parted) imageNotice.value = IMAGES_KEPT;
  if (result === 'failed') {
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
const draftCount = computed(() => {
  const count = draftList.value.length;
  return `${count} ${count === 1 ? 'draft' : 'drafts'}`;
});
// The draft Ctrl+S on an empty field starts from.
const lastDraft = computed(() => {
  const last = draftList.value.at(-1);
  return last ? draftLabel(last) : '';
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

// A take back and a draft coming back both fill an empty field: neither starts during the other.
let taking = false;
let reopening = 0;
async function reopens<T>(work: () => Promise<T>): Promise<T> {
  reopening++;
  try {
    return await work();
  } finally {
    reopening--;
  }
}

function fieldNow() {
  return {
    key: target.value ? threadKey(target.value) : '',
    text: draft.value,
    images: images.value.map((image) => image.id),
  };
}

const DRAFT_KEPT = 'The draft stays in your drafts: the field was written in meanwhile.';

// False when the draft stays in its stack: another conversation opened since it was taken, or the
// field no longer holds what it did then.
async function restoreDraft(
  key: string,
  restored: Draft,
  was: ReturnType<typeof fieldNow>,
): Promise<boolean> {
  const shown = target.value ? threadKey(target.value) : null;
  const { here, problem } = await landsHere(props.chat.drafts, key, shown, restored);
  if (!here) {
    if (problem) imageNotice.value = problem;
    return false;
  }
  if (!stillWritten(was, fieldNow())) {
    const result = await props.chat.drafts.putBack(key, restored);
    imageNotice.value = result === 'failed' ? PUSH_NOTICE.failed : DRAFT_KEPT;
    return false;
  }
  first.value = restored.first ?? 1;
  draft.value = placeMarks(restored.text, restored.images.length, first.value);
  images.value = restored.images;
  editing.value = null;
  imageNotice.value = null;
  return true;
}

// Sets what is being written aside, or brings the last draft back when nothing is written.
async function keepDraft(): Promise<void> {
  if (!target.value || taking) return;
  const key = threadKey(target.value);
  const written = { text: ownText(), images: images.value, first: first.value };
  const typed = draft.value;
  if (written.text.trim() !== '' || written.images.length > 0) {
    const ids = written.images.map((image) => image.id);
    const result = await props.chat.drafts.push(key, written);
    const held = props.chat.unsent.of(key);
    const unchanged =
      held !== undefined &&
      stillWritten(
        { key, text: typed, images: ids },
        { key, text: held.text, images: held.images.map((image) => image.id) },
      );
    if (result === 'saved') {
      if (!unchanged) return;
      if (target.value && threadKey(target.value) === key) clearField();
      else props.chat.unsent.drop(key, typed, ids, written.first);
    } else if (result !== 'empty') imageNotice.value = PUSH_NOTICE[result];
    return;
  }
  if (draftsOpen.value) {
    draftsOpen.value = false;
    return;
  }
  const was = fieldNow();
  await reopens(async () => {
    const last = await props.chat.drafts.reopen(key);
    if (last === 'several') return toggleDrafts();
    if (!last) return;
    if ('problem' in last) imageNotice.value = last.problem;
    else await restoreDraft(key, last.draft, was);
  });
}

async function pickDraft(picked: Draft): Promise<boolean> {
  if (!target.value || taking) return false;
  const key = threadKey(target.value);
  const was = fieldNow();
  const current = { text: ownText(), images: images.value, first: first.value };
  return reopens(async () => {
    const result = await props.chat.drafts.swap(key, picked.id, current);
    if ('draft' in result) {
      if (!(await restoreDraft(key, result.draft, was))) return false;
      draftsOpen.value = false;
      if (result.problem) imageNotice.value = result.problem;
      return !result.problem;
    }
    imageNotice.value = result.problem;
    return false;
  });
}

async function removeDraft(picked: Draft): Promise<void> {
  if (!target.value) return;
  const problem = await props.chat.drafts.remove(threadKey(target.value), picked.id);
  if (problem) imageNotice.value = problem;
}

async function sendDraft(picked: Draft, mode: SendMode = 'queue'): Promise<void> {
  if (await pickDraft(picked)) await send(mode);
}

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
    commands: props.actions?.commands ?? [],
    host: props.actions?.host as CommandHost,
    presets: props.actions?.presets?.list ?? [],
    agents: served.value ? choices.value : [],
  });

const queued = computed(() => (thread.value ? queueOf(thread.value) : []));
// Those the server lists, which gestures can act on.
const waiting = computed(() => queued.value.filter((each) => !each.unsent));
// Only the session's own messages wait in a queue that can be rewritten and forced.
const ownQueue = computed(() => target.value !== null && target.value.agent === null);
// The queued message selected from the field, and the one being rewritten in it.
const pickedId = ref<string | undefined>(undefined);
const picked = computed(() => waiting.value.find((each) => each.id === pickedId.value));
// `opened`: the field as it last matched the message.
const editing = ref<{
  id: string;
  // The number of its first image, when it has some.
  first: number | undefined;
  hadImages: boolean;
  // Images the server holds for it and this client does not.
  unheld: number;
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
    armed.value = null;
  },
  { immediate: true },
);

// The number the field's first image will have: an edited message keeps its own.
const nextImage = computed(() => editing.value?.first ?? thread.value?.nextImage ?? 1);
const empty = computed(() => draft.value === '' && images.value.length === 0);
watch(empty, (now) => {
  if (!now) pickedId.value = undefined;
});

// Shown in grey, never part of the field until taken. Only the session's own thread has one.
const suggested = computed(() => {
  const shown = target.value;
  if (!shown || shown.agent !== null || state.connection !== 'open') return null;
  if (!canWrite.value || props.itemOpen || !empty.value) return null;
  if (editing.value || picked.value || draftsOpen.value) return null;
  const text = runnerOf(state, shown.session, null)?.suggestion;
  return !text || state.ignoredSuggestions[shown.session] === text ? null : text;
});
watch([empty, () => target.value?.session], ([now, session], [, before]) => {
  if (!now && session !== undefined && session === before) ignoreSuggestion(session);
});

function ignoreSuggestion(session: string): void {
  const text = runnerOf(state, session, null)?.suggestion;
  if (text) state.ignoredSuggestions[session] = text;
}

function takeSuggestion(): void {
  if (suggested.value === null) return;
  draft.value = suggested.value;
}

async function clickSuggestion(): Promise<void> {
  takeSuggestion();
  await nextTick();
  composer.value?.focus();
}

function editable(row: QueuedMessage): boolean {
  return ownQueue.value && row.label === undefined && row.state === 'queued';
}

// A queued message as the field holds it.
function contentOf(row: QueuedMessage): { text: string; images: PendingImage[]; first: number } {
  const number = row.firstImage ?? 1;
  return {
    // Without the images, the text may still end with the server's line for each.
    text: row.images ? placeMarks(row.text, row.images.length, number) : unmarked(row.text),
    images: (row.images ?? []).map((image) => ({
      ...image,
      id: crypto.randomUUID(),
      bytes: byteSize(image.data),
    })),
    first: number,
  };
}

function fill(content: DraftContent): void {
  first.value = content.first ?? 1;
  draft.value = content.text;
  images.value = content.images;
}

// Withdrawing a message whose images this client does not hold would lose them.
function unheldImages(row: QueuedMessage): boolean {
  return !row.images && Boolean(row.imageCount);
}

function takeable(row: QueuedMessage): boolean {
  return row.label === undefined && (!unheldImages(row) || editable(row));
}

// Whether the server took it back, and whether its conversation is still the one shown.
const ASIDE = {
  taken: {
    here: 'The message taken back is in your drafts.',
    left: 'The message taken back is in the drafts of the conversation you left.',
  },
  unanswered: {
    here: 'The message is in your drafts and may still be queued.',
    left: 'The message is in the drafts of the conversation you left and may still be queued.',
  },
};

const NOT_TAKEN = 'The message could not be taken back: it may already be read.';

async function takeBack(row: QueuedMessage): Promise<void> {
  const shown = target.value;
  if (!shown || taking || reopening > 0 || !takeable(row) || offline()) return;
  if (unheldImages(row)) return edit(row);
  pickedId.value = undefined;
  const key = threadKey(shown);
  const content = contentOf(row);
  taking = true;
  const outcome = await props.chat.withdraw(shown, row.id).finally(() => (taking = false));
  const shows = () => !unmounted && target.value !== null && threadKey(target.value) === key;
  if (outcome === 'kept') {
    if (shows()) imageNotice.value = NOT_TAKEN;
    return;
  }
  if (outcome === 'taken' && shows() && empty.value) {
    editing.value = null;
    fill(content);
    return;
  }
  const result = await props.chat.drafts.putBack(key, content);
  const saved = ASIDE[outcome][shows() ? 'here' : 'left'];
  imageNotice.value = result === 'failed' ? PUSH_NOTICE.failed : saved;
}

function edit(row: QueuedMessage): void {
  if (!editable(row)) return;
  pickedId.value = undefined;
  fill(contentOf(row));
  editing.value = {
    id: row.id,
    first: row.firstImage,
    hadImages: Boolean(row.images?.length),
    unheld: row.images ? 0 : (row.imageCount ?? 0),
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
  const parsed = parseAction(
    stripMarks(text, images.value.length, first.value),
    props.actions?.commands ?? [],
  );
  if (parsed && text.startsWith('/')) {
    const written = draft.value;
    let theirs = false;
    if (parsed.type === 'namespace') {
      sending = true;
      theirs = await harnessHas(parsed.word).finally(() => (sending = false));
      if (editing.value !== current || draft.value !== written) return;
    }
    if (!theirs) {
      routeNotice.value = 'An action does not go in the queue: send it as a new message.';
      return;
    }
  }
  if (!parsed && presetSend.launches(text)) {
    routeNotice.value = 'A preset does not go in the queue: send it as a new message.';
    return;
  }
  const replaced = current.hadImages || images.value.length > 0;
  const sent = {
    key: threadKey(shown),
    text: draft.value,
    images: images.value.map((image) => image.id),
  };
  let result: 'saved' | 'gone' | 'failed' = 'gone';
  if (waiting.value.some((each) => each.id === current.id)) {
    sending = true;
    result = await props.chat
      .edit(shown, current.id, text, replaced ? toChatImages(images.value, first.value) : undefined)
      .finally(() => (sending = false));
  }
  if (editing.value?.id !== current.id || result === 'failed') return;
  if (result === 'gone') {
    const alone = ownText();
    if (alone !== draft.value) imageNotice.value = IMAGES_KEPT;
    draft.value = alone;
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
    editing.value = {
      id: current.id,
      first: current.first,
      hadImages: sent.images.length > 0,
      unheld: current.unheld,
      opened: sent,
    };
    return;
  }
  clearField();
  return current.id;
}

function withdraw(id: string): void {
  if (target.value) void props.chat.withdraw(target.value, id);
}

async function choose(shown: ThreadTarget, id: string, moment: SendMoment): Promise<void> {
  const refused = await props.chat.moment(shown, id, moment);
  if (refused) routeNotice.value = refused;
}

// Leaves the field, an edit and the drafts as they are.
function chooseQueued(id: string, moment: SendMoment): void {
  if (!target.value || offline()) return;
  void choose(target.value, id, moment);
  // Its row, and the button that had the focus, leave the list.
  if (moment === 'now') composer.value?.focus();
}

// To the moment the server names next; a server that names none only knows how to force.
async function advance(shown: ThreadTarget, id: string): Promise<void> {
  const timing = queued.value.find((each) => each.id === id)?.timing;
  if (!timing) await props.chat.force(shown, id);
  else if (timing.next) await choose(shown, id, timing.next);
}

// Ctrl+Enter: what is written goes into the running turn; a queued message changes moment.
async function steer(): Promise<void> {
  const shown = target.value;
  if (!shown || offline() || props.guarded?.()) return;
  if (draftsOpen.value) {
    const item = draftList.value.find((each) => each.id === draftPick.value);
    if (item) await sendDraft(item, 'steer');
    return;
  }
  if (picked.value) {
    const { id, label, timing } = picked.value;
    if (ownQueue.value && (label === undefined || timing?.next)) await advance(shown, id);
  } else if (editing.value) {
    const id = await save();
    if (id) await advance(shown, id);
  } else if (!empty.value) {
    await send('steer');
  } else if (ownQueue.value && waiting.value.length > 0) {
    const first = waiting.value.find((each) => each.state === 'forced') ?? waiting.value[0]!;
    await advance(shown, first.id);
  }
}

// Before the editor, which would send or type them.
function guard(event: KeyboardEvent): void {
  if (event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!(isAnswerKey(event) || digitRow(event) !== null) || !props.guarded?.()) return;
  event.preventDefault();
  event.stopPropagation();
}

// The keys that do more than edit the text; the field keeps the focus throughout.
function claim(event: KeyboardEvent, vim: VimMode | null): ComposerAction | null {
  const drafting = draftsOpen.value;
  const action = composerAction(event, {
    vim,
    empty: empty.value,
    queued: waiting.value.length,
    picking: drafting || picked.value !== undefined,
    editing: editing.value !== null,
    suggested: suggested.value !== null,
  });
  if (!action || action === 'newline') return action;
  // A letter that left the list would be followed by ones typed into the field.
  const letter = event.key.length === 1;
  if (action === 'take') {
    takeSuggestion();
  } else if (action === 'type') {
    pickedId.value = undefined;
    draftsOpen.value = false;
  } else if (action === 'submit') {
    // A held key must not confirm, or run what its first press completed.
    if (!event.repeat) void send();
  } else if (drafting) {
    void draftKey(action, letter);
  } else if (
    action === 'previous' &&
    !picked.value &&
    !editing.value &&
    waiting.value.length === 1 &&
    takeable(waiting.value[0]!)
  ) {
    void takeBack(waiting.value[0]!);
  } else if (action === 'previous' || action === 'next') {
    pickedId.value =
      neighbour(
        waiting.value.map((each) => each.id),
        picked.value?.id,
        action === 'previous' ? -1 : 1,
        letter,
      ) ?? undefined;
  } else if (action === 'leave') {
    if (picked.value) pickedId.value = undefined;
    else clearField();
  } else if (picked.value) {
    if (action === 'open') void takeBack(picked.value);
    else withdraw(picked.value.id);
  }
  return action;
}

async function draftKey(action: ComposerAction, letter: boolean): Promise<void> {
  const ids = draftList.value.map((each) => each.id);
  const current = draftList.value.find((each) => each.id === draftPick.value);
  if (action === 'leave') draftsOpen.value = false;
  else if (action === 'previous' || action === 'next') {
    const next = neighbour(ids, current?.id, action === 'previous' ? -1 : 1, letter);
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
    .map(([id, { state: at, text }]) => ({
      id,
      note: CHECK_NOTES[at],
      text: text || '[image]',
      settling: at === 'checking',
    }));
});

watch(draft, (text) => {
  if (armed.value === null || text === armed.value) return;
  armed.value = null;
  routeNotice.value = null;
});

// A confirmation taken away no longer waits for its Enter.
function dismissRoute(): void {
  routeNotice.value = null;
  armed.value = null;
}

async function harnessHas(name: string): Promise<boolean> {
  if (!harness.value) return false;
  const listed = await props.chat.commands(harness.value.target, true);
  return listed.some((command) => command.name === name || command.aliases?.includes(name));
}

const presetSend = createPresetSend({
  presets: () => props.actions?.presets,
  field: props.chat.field,
  key: () => (target.value ? threadKey(target.value) : null),
  launched: (key, text) => props.chat.unsent.drop(key, text),
  say: (why) => (routeNotice.value = why),
});

// Runs what the line calls, or says why not; false: it is a message.
async function act(call: ActionCall<CommandHost>, key: string): Promise<boolean> {
  const { host } = props.actions!;
  const typed = draft.value;
  const here = () => target.value !== null && threadKey(target.value) === key;
  if (call.type === 'preset') {
    await presetSend.launch(call, key);
  } else if (call.type === 'replaced') {
    if (await harnessHas(call.name)) return false;
    if (here()) routeNotice.value = call.text;
  } else if (call.type === 'notice') {
    routeNotice.value = call.text;
  } else if (call.type === 'missing') {
    const { action, args, param } = call;
    const values = await param.values?.(host, args.split(/\s+/).filter(Boolean));
    if (!here() || draft.value !== typed) return true;
    if (values?.length) {
      routeNotice.value = null;
      draft.value = `${typed.trimEnd()} `;
      await nextTick();
      composer.value?.complete();
    } else {
      routeNotice.value = values
        ? nothingToOffer(action, param)
        : `Say the ${param.name}: /${fullName(action)} ${usage(action)}`;
    }
  } else if (call.action.confirm && armed.value !== typed) {
    armed.value = typed;
    routeNotice.value = `${call.action.confirm}. Enter again to run it.`;
  } else {
    armed.value = null;
    routeNotice.value = null;
    const why = await runAction(call.action, host, call.args);
    if (!why) props.chat.unsent.drop(key, typed);
    else if (here()) routeNotice.value = why;
  }
  return true;
}

// From Enter until the text leaves the composer: attaching or a command may take a while.
let sending = false;

async function send(mode: SendMode = 'queue'): Promise<void> {
  const shown = target.value;
  if (!shown || !canWrite.value || sending || offline()) return;
  if (editing.value) return void save();
  const key = threadKey(shown);
  const here = () => target.value !== null && threadKey(target.value) === key;
  const line = stripMarks(draft.value, images.value.length, first.value);
  if (served.value && line.startsWith('/') && !parseAction(line, props.actions?.commands ?? [])) {
    sending = true;
    const goes = await presetSend.ready(line, key, harnessHas).finally(() => (sending = false));
    if (!goes) return;
  }
  const call =
    props.actions &&
    actionCall(line, props.actions.commands, props.actions.host, props.actions.presets?.list ?? []);
  if (call) {
    sending = true;
    if (await act(call, key).finally(() => (sending = false))) return;
  }
  routeNotice.value = null;
  const moves = session.value!.can.takeOver;
  // A terminal session's agents are its terminal's: only its main moves to the server.
  const from = moves ? { session: shown.session, agent: null } : shown;
  const text = draft.value;
  const pending = images.value;
  const sent = pending.map((image) => image.id);
  const numbered = first.value;
  let left = false;
  sending = true;
  try {
    const result = await props.chat.submit(from, text, {
      agents: agentNames.value,
      workspace: summary.value?.workspace ?? null,
      working: working.value,
      busy: (agent) => targetRuns(state, from.session, agent),
      images: toChatImages(pending, numbered),
      mode,
      ...(moves ? { mainOnly: true, attach: () => props.attach(shown) } : {}),
      beforeSend() {
        left = true;
        sending = false;
        // One that came while typing is outdated before the server withdraws it.
        if (from.agent === null) ignoreSuggestion(from.session);
        props.chat.unsent.drop(key, text, sent, numbered);
        if (!here()) return;
        emit('sent');
        imageNotice.value = null;
      },
    });
    if (result === 'failed') {
      // Images added meanwhile are all the field may hold: they follow those of the message.
      const now = {
        key: target.value ? threadKey(target.value) : null,
        text: stripMarks(draft.value, images.value.length, first.value),
      };
      if (
        !unmounted &&
        !editing.value &&
        takesBack(threadKey(from), now) &&
        mergeImages(pending, images.value).dropped === 0
      ) {
        const { kept } = mergeImages(pending, images.value);
        first.value = numbered;
        draft.value = placeMarks(text, kept.length, numbered);
        images.value = kept;
      } else await props.chat.keepUnsent(from, { text, images: pending, first: numbered });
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
  }
}

function drop(event: DragEvent): void {
  if (!event.dataTransfer) return;
  event.preventDefault();
  const { paths, unnamed } = droppedPaths(event.dataTransfer);
  if (paths.length > 0) void props.references.drop(paths);
  else if (unnamed > 0) {
    props.references.fail(
      'The browser gives no path for a dropped file: type its absolute path below.',
    );
  }
}

function over(event: DragEvent): void {
  if (carriesFiles(event.dataTransfer)) event.preventDefault();
}

// Who gets the text, when it is not the session.
const addressee = computed(() => {
  if (interactive.value || editing.value) return null;
  const input = parseChatInput(draft.value, { agents: agentNames.value });
  if (input.type !== 'message') return null;
  if (input.target.to === 'all') return 'the session and every agent at work';
  return input.target.to === 'agent' ? input.target.name : null;
});
</script>

<template>
  <p
    v-if="heldBack && state.connection !== 'open'"
    class="notice"
    role="status"
    title="Click to dismiss"
    data-testid="offline"
    @click="heldBack = false"
  >
    Not connected to a Rucher server: what you wrote is kept, send it once it is back.
  </p>
  <p
    v-for="check in checks"
    :key="check.id"
    class="notice check"
    :class="{ settling: check.settling }"
    role="status"
    :title="check.settling ? undefined : 'Click to dismiss'"
    data-testid="check"
    @click="chat.dismissCheck(check.id)"
  >
    {{ check.note }}: {{ check.text }}
  </p>
  <p
    v-if="routeNotice"
    class="notice"
    role="status"
    title="Click to dismiss"
    data-testid="route-notice"
    @click="dismissRoute"
  >
    {{ routeNotice }}
  </p>
  <p
    v-if="canWrite && failed && !failureSeen"
    class="notice"
    role="status"
    title="Click to dismiss"
    data-testid="activity"
    @click="failureSeen = true"
  >
    ⚠ turn failed
  </p>
  <QueuedMessages
    :messages="queued"
    :name="targetName"
    :session="ownQueue"
    :running="running"
    :held="target ? runnerOf(desk.state, target.session, null)?.held : undefined"
    :picked="picked?.id"
    :editing="editing?.id"
    @withdraw="withdraw"
    @choose="chooseQueued"
  />
  <button
    v-if="canWrite && draftList.length > 0"
    type="button"
    class="draft-line"
    data-testid="drafts-toggle"
    :aria-expanded="draftsOpen"
    @click="toggleDrafts"
  >
    <span class="count">{{ draftCount }}</span>
    <span class="last">{{ lastDraft }}</span>
    <span class="how">Ctrl+S to reopen</span>
  </button>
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
  <p v-if="draftsOpen && draftList.length > 0" class="drafts-hint" data-testid="drafts-hint">
    {{ empty ? 'j k to move · ' : '' }}Enter edits · Delete removes · Esc goes back
  </p>
  <p class="sr" aria-live="polite" data-testid="draft-announced">{{ announcedDraft }}</p>
  <p v-if="editing" class="editing" role="status" data-testid="editing">
    Editing a queued message · Enter saves · Esc cancels
  </p>
  <p
    v-if="imageNotice"
    class="notice"
    role="status"
    title="Click to dismiss"
    data-testid="image-notice"
    @click="imageNotice = null"
  >
    {{ imageNotice }}
  </p>
  <p v-if="canWrite && addressee" class="addressee" role="status" data-testid="addressee">
    → <strong>{{ addressee }}</strong>
  </p>
  <p class="sr" aria-live="polite" data-testid="suggestion-announced">
    {{ suggested === null ? '' : `Suggested message: ${suggested} Tab takes it.` }}
  </p>
  <form
    v-if="canWrite"
    class="composer"
    :class="{ suggested: suggested !== null }"
    data-testid="composer-form"
    @submit.prevent
    @steer="steer"
    @dragover="over"
    @drop="drop"
    @paste.capture="paste"
    @keydown.capture="guard"
  >
    <Composer
      ref="composer"
      v-model="draft"
      v-model:images="images"
      v-model:first="first"
      :next="nextImage"
      :vim="vimStore.on"
      :conversation="target ? threadKey(target) : undefined"
      :label="`Message to ${recipient}`"
      :placeholder="suggested ?? placeholder"
      :suggest="suggestFor"
      :claim="claim"
      @keydown="key"
    />
    <button
      v-if="suggested !== null"
      type="button"
      class="take"
      aria-label="Take the suggested message (Tab)"
      data-testid="take-suggestion"
      @click="clickSuggestion"
    >
      Tab to take
    </button>
  </form>
</template>

<style scoped>
p {
  margin: 0;
}
.notice,
.editing,
.drafts-hint,
.addressee {
  padding: 0 4px;
  font-size: var(--fs);
}
.notice {
  color: var(--danger);
  cursor: pointer;
}
.notice.settling {
  cursor: default;
}
.editing,
.drafts-hint {
  color: var(--muted);
}
.addressee {
  color: var(--muted);
}
.addressee strong {
  color: var(--fg);
  font-weight: 500;
}
.check {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composer {
  position: relative;
  border: 1px solid var(--border-strong);
  border-radius: 14px;
  background: var(--panel-2);
}
.composer.suggested :deep(.cm-content) {
  padding-right: 120px;
}
/* A solid block cursor would hide the first letter. */
.composer.suggested :deep(.cm-fat-cursor) {
  background: none !important;
  outline: 1px solid var(--focus);
}
.take {
  position: absolute;
  top: 18px;
  right: 14px;
  padding: 0 6px;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  background: none;
  font-size: var(--fs);
  color: var(--muted);
}
.take:hover {
  color: var(--fg-strong);
}
.draft-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 0 4px;
  border: 0;
  background: none;
  text-align: left;
  font-size: var(--fs-l);
  color: var(--muted);
}
.draft-line .count {
  color: var(--fg-2);
  white-space: nowrap;
}
.draft-line .last,
.drafts .label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.draft-line .how {
  font-size: var(--fs);
  white-space: nowrap;
}
.drafts {
  margin: 0;
  padding: 4px;
  list-style: none;
  max-height: 10rem;
  overflow-y: auto;
  border-radius: 10px;
  background: var(--panel-2);
  font-size: var(--fs-l);
}
.drafts li {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 2px 10px;
  border-radius: 8px;
}
.drafts li.picked {
  background: var(--selected);
}
.drafts .label {
  color: var(--muted);
}
.drafts button {
  padding: 0 4px;
  border: 0;
  background: none;
  font-size: var(--fs);
  color: var(--fg-2);
}
.drafts button:hover:not(:disabled) {
  color: var(--fg-strong);
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
