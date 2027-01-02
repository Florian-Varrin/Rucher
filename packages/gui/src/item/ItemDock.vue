<script setup lang="ts">
import type { PendingItem, PendingOption } from '@rucher/protocol';
import { earlyWords } from '../desk/early.ts';
import { permissionAnswers } from '../desk/permission.ts';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUpdated,
  provide,
  ref,
  watch,
  watchEffect,
} from 'vue';
import { targetRuns } from '../chat/activity.ts';
import { FOLDS, threadFolds, useKeptSelection } from '../chat/folds.ts';
import QueuedMessages from '../chat/QueuedMessages.vue';
import { type Chat, threadKey } from '../chat/store.ts';
import { keepRows, queueOf, type ViewItem, withOutgoing, workItems } from '../chat/thread.ts';
import ThreadItem from '../chat/ThreadItem.vue';
import { lineParts, visible } from '../chat/tools.ts';
import type { Desk } from '../desk/store.ts';
import type { Modal } from '../modal/store.ts';
import { isTyping } from '../shell/commands.ts';
import Destination from '../ui/Destination.vue';
import TextEditor from '../ui/TextEditor.vue';
import { cardKey, isTextField } from './keys.ts';
import Select from '../ui/Select.vue';
import OptionList from './OptionList.vue';
import PlanApproval from './PlanApproval.vue';
import { heldCall } from './raw.ts';
import { cutBelow, optionRows, questionRows } from './rows.ts';
import { isHeldPick, recommendedRow, walksQuestions } from './series.ts';
import { CHANGED_NOTICE, GONE_NOTICE, type Series } from './store.ts';

// One waiting item, in place of the composer: what the server says of it and what it offers.
const props = defineProps<{
  desk: Desk;
  chat: Chat;
  series: Series;
  session: string;
  item: PendingItem;
  modal?: Modal | undefined;
  // The plan this item is about has an edit neither saved nor discarded.
  unsaved?: 'here' | 'elsewhere' | undefined;
}>();
const emit = defineEmits<{ edit: [item: PendingItem]; detail: [item: PendingItem] }>();
const state = props.series.state;

const root = ref<HTMLElement | null>(null);
const field = ref<InstanceType<typeof TextEditor> | null>(null);
const walking = computed(() => walksQuestions(props.item));
const questions = computed(() => props.item.question?.questions ?? []);
const questionIndex = computed(() => (walking.value ? props.series.questionAt(props.item.id) : 0));
const currentQuestion = computed(() => questions.value[questionIndex.value]);
const multi = computed(() => Boolean(currentQuestion.value?.multiSelect));
const rows = computed(() => {
  if (!walking.value) return optionRows(props.item);
  const at = questionIndex.value;
  const picked = props.series.picksOf(props.item.id)[at] ?? [];
  const answered = Boolean(props.series.freeOf(props.item.id)[at]?.trim() || picked.length);
  const last = at === questions.value.length - 1;
  return questionRows(props.item, at, {
    picked,
    ...(multi.value && answered ? { next: last ? 'Send' : 'Next' } : {}),
  });
});
const held = computed(() =>
  props.item.detail?.type === 'raw'
    ? heldCall(props.item.text, props.item.detail.text)
    : { text: visible(props.item.text), raw: null },
);
const active = computed({
  get: () => {
    const at = rows.value.findIndex((row) => row.id === state.option);
    return at < 0 ? recommendedRow(rows.value) : at;
  },
  set: (index: number) => {
    state.option = rows.value[index]?.id ?? state.option;
  },
});
const asking = ref<PendingOption | null>(null);
const hasFree = computed(() => (walking.value || Boolean(props.item.freeText)) && !asking.value);
// The free answer's row is selected like an option, and only entered on demand.
const onFree = ref(rows.value.length === 0 && (walking.value || Boolean(props.item.freeText)));
const writing = ref(false);
const freeKey = ref<HTMLButtonElement | null>(null);
const options = ref<InstanceType<typeof OptionList> | null>(null);
const planApproval = ref<InstanceType<typeof PlanApproval> | null>(null);
const planAgent = computed(() =>
  props.modal && props.item.detail?.type === 'plan' ? props.item.detail.agent : null,
);
const graphDrawn = ref(false);
watchEffect(() => {
  graphDrawn.value = planApproval.value?.drawn === true;
});
const position = computed(() => props.series.position());
const early = computed(() => props.desk.state.early?.[`${props.session}/${props.item.id}`]);
// An answer held until the plan's step changes are over.
const holding = ref(false);
// The item whose discussion was asked for.
const opening = ref<string | null>(null);
const doing = computed(() => {
  if (early.value?.checking || early.value?.effect?.type === 'works')
    return earlyWords(early.value);
  if (holding.value) return 'Saving the step change first…';
  return state.busy && opening.value === props.item.id ? 'Opening…' : null;
});
const locked = computed(
  () => holding.value || state.busy || state.frozen !== null || early.value?.effect !== undefined,
);
const describedBy = computed(() =>
  ['item-text', props.item.note && 'item-note', props.item.destination && 'item-destination']
    .filter(Boolean)
    .join(' '),
);
const written = computed({
  get: () =>
    walking.value
      ? (props.series.freeOf(props.item.id)[questionIndex.value] ?? '')
      : props.series.textOf(props.item.id),
  set: (text: string) => {
    if (walking.value) {
      props.series.writeFree(props.item.id, questionIndex.value, text);
      // The text is the answer: picks left beside it would win over it.
      if (text.trim()) props.series.pickAnswer(props.item.id, questionIndex.value, []);
    } else props.series.write(props.item.id, text);
  },
});
const shownText = computed(() =>
  walking.value && currentQuestion.value ? currentQuestion.value.text : held.value.text,
);

function fieldValue(ask: PendingOption['ask'][number]): string {
  const typed = props.series.fieldOf(props.item.id, asking.value!.id, ask.field);
  return typed ?? ask.value ?? '';
}

function writeField(field: string, value: string): void {
  props.series.writeField(props.item.id, asking.value!.id, field, value);
}

const target = computed(() =>
  props.item.thread && props.item.agent
    ? { session: props.session, agent: props.item.agent, thread: props.item.thread.id }
    : null,
);
const thread = computed(() => (target.value ? props.chat.thread(target.value) : null));
const messages = computed<ViewItem[]>((before) =>
  keepRows(thread.value ? workItems(withOutgoing(thread.value, thread.value.items)) : [], before),
);
// The message on its way, until the thread holds it.
const saying = computed(() => {
  const effect = early.value?.effect;
  if (effect?.type !== 'value' || typeof effect.value !== 'string') return null;
  const text = effect.value;
  const said = messages.value.findLast((one) => one.kind === 'message' && one.role === 'user');
  const held =
    thread.value?.queued.some((one) => one.text === text) ||
    (said?.kind === 'message' && said.text === text);
  return held ? null : text;
});
provide(FOLDS, () => threadFolds(target.value ? threadKey(target.value) : ''));
useKeptSelection(() => root.value);
watch(
  () => (target.value ? threadKey(target.value) : null),
  () => {
    if (target.value) void props.chat.open(target.value);
  },
  { immediate: true },
);
const discussing = computed(
  () => target.value !== null && targetRuns(props.desk.state, props.session, props.item.agent),
);

function focus(): void {
  root.value?.focus();
}

// A button that gets disabled drops the focus, and the next keys would go to the app.
watch(
  () => state.frozen,
  () =>
    void nextTick(() => {
      if (!root.value?.contains(document.activeElement)) focus();
    }),
);
function highlightQuestion(): void {
  if (!walking.value) return;
  const at = questionIndex.value;
  const free = props.series.freeOf(props.item.id)[at]?.trim();
  const picked = props.series.picksOf(props.item.id)[at] ?? [];
  onFree.value = rows.value.length === 0;
  if (multi.value && (picked.length > 0 || free)) {
    const next = rows.value.findIndex((row) => row.id === 'continue');
    if (next >= 0) {
      active.value = next;
      return;
    }
  }
  if (free) {
    onFree.value = true;
    return;
  }
  const chosen = rows.value.findIndex((row) => row.picked);
  active.value = chosen >= 0 ? chosen : 0;
}
onMounted(() => {
  highlightQuestion();
  void nextTick(focus);
});
watch(questionIndex, highlightQuestion);

// Approving would freeze the plan without the edit.
const waits = (option: PendingOption): boolean =>
  props.unsaved !== undefined && (option.role === 'act' || option.role === 'edit');

function sendAnswers(): void {
  const questionsAsked = props.item.question?.questions;
  if (!questionsAsked) return;
  const answers = permissionAnswers(
    questionsAsked,
    props.series.picksOf(props.item.id),
    props.series.freeOf(props.item.id),
  );
  if (answers) void props.series.reply({ answers });
}

function advanceQuestion(): void {
  if (questionIndex.value < questions.value.length - 1)
    props.series.showQuestion(props.item.id, questionIndex.value + 1);
  else sendAnswers();
}

function goBack(): void {
  if (walking.value && questionIndex.value > 0)
    props.series.showQuestion(props.item.id, questionIndex.value - 1);
}

function pick(index: number): void {
  const row = rows.value[index];
  if (!row || row.option.unavailable || locked.value || Date.now() < state.armedAt) return;
  onFree.value = false;
  active.value = index;
  if (waits(row.option)) return;
  if (walking.value && row.id === 'continue') return advanceQuestion();
  if (walking.value && row.id.startsWith('q:')) {
    const at = questionIndex.value;
    const current = [...(props.series.picksOf(props.item.id)[at] ?? [])];
    if (multi.value) {
      props.series.pickAnswer(
        props.item.id,
        at,
        current.includes(row.label)
          ? current.filter((label) => label !== row.label)
          : [...current, row.label],
      );
      props.series.writeFree(props.item.id, at, '');
      return;
    }
    props.series.pickAnswer(props.item.id, at, [row.label]);
    props.series.writeFree(props.item.id, at, '');
    return advanceQuestion();
  }
  if (row.option.role === 'edit') emit('edit', props.item);
  else if (row.option.ask.length > 0 || row.option.confirm) {
    asking.value = row.option;
    void nextTick(() => {
      const first = root.value?.querySelector<HTMLElement>('[data-ask]');
      (first?.querySelector<HTMLElement>('.cm-content') ?? first)?.focus();
    });
  } else void answerOption(row.id);
}

async function answerOption(option: string, fields?: Record<string, string>): Promise<void> {
  const send = (id: string): void => {
    const discuss = props.item.options.find((each) => each.id === id)?.role === 'discuss';
    opening.value = discuss && !props.item.thread ? props.item.id : null;
    void props.series.reply({ option: id, ...(fields ? { fields } : {}) });
  };
  const changes = planApproval.value?.settled();
  if (!changes) return send(option);
  const item = props.item.id;
  const at = props.item.options.findIndex((each) => each.id === option);
  holding.value = true;
  const taken = await changes;
  // The list may name the plan's new version in the option.
  await nextTick();
  holding.value = false;
  const now = props.item.id === item ? props.item.options[at] : undefined;
  if (taken && root.value && now) send(now.id);
}

const asked = computed(() => asking.value?.ask.every((ask) => fieldValue(ask).trim()) ?? false);

function sendAsked(): void {
  const option = asking.value;
  if (!option || !asked.value || holding.value || waits(option)) return;
  const fields = Object.fromEntries(option.ask.map((ask) => [ask.field, fieldValue(ask).trim()]));
  void answerOption(option.id, fields);
}

function sendText(): void {
  const text = written.value.trim();
  if (!text || holding.value) return;
  if (walking.value) {
    props.series.writeFree(props.item.id, questionIndex.value, text);
    props.series.pickAnswer(props.item.id, questionIndex.value, []);
    advanceQuestion();
    return;
  }
  void props.series.reply({ text });
}

function back(): void {
  asking.value = null;
  void nextTick(() => (rows.value.length > 0 ? options.value?.focus() : focus()));
}

const askOptions = (choices: readonly string[]) => [
  { value: '', label: 'Pick one', disabled: true },
  ...choices.map((choice) => ({ value: choice, label: choice })),
];

// Past the options comes the free answer's row.

function select(index: number): void {
  onFree.value = hasFree.value && index === rows.value.length;
  if (onFree.value) freeKey.value?.focus();
  else {
    active.value = index;
    options.value?.focus();
  }
}

function selected(index: number): void {
  onFree.value = false;
  active.value = index;
}

function move(delta: number): void {
  const count = rows.value.length + (hasFree.value ? 1 : 0);
  if (count === 0) return;
  const at = onFree.value ? rows.value.length : active.value;
  select((at + delta + count) % count);
}

const write = (): void => field.value?.focus();

const about = ref<HTMLElement | null>(null);
const overflows = ref(false);
const atEnd = ref(false);

const choices = ref<HTMLElement | null>(null);
const cut = ref(false);
const below = ref(0);

function measureChoices(): void {
  // The form scrolls its questions itself.
  const list = choices.value;
  if (!list) return;
  cut.value = list.scrollHeight > list.clientHeight + 1;
  const bottoms = [...list.querySelectorAll('li, fieldset')].map(
    (row) => row.getBoundingClientRect().bottom,
  );
  below.value = cutBelow(bottoms, list.getBoundingClientRect().bottom);
}

function measure(): void {
  measureChoices();
  const box = about.value;
  if (!box) return;
  overflows.value = box.scrollHeight > box.clientHeight + 1;
  atEnd.value = box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
}

let resized: ResizeObserver | null = null;
let frame = 0;
onMounted(() => {
  // A frame later: measuring resizes what is observed.
  resized = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      measure();
      options.value?.reveal();
    });
  });
  resized.observe(about.value!);
  resized.observe(choices.value!);
});
onUpdated(() => void nextTick(measure));
onBeforeUnmount(() => {
  resized?.disconnect();
  cancelAnimationFrame(frame);
});

// Before the field, which would move its cursor with them.
function page(event: KeyboardEvent): void {
  const down = event.key === 'PageDown';
  if (!about.value || (!down && event.key !== 'PageUp')) return;
  if ((event.target as Element).getAttribute('aria-expanded') === 'true') return;
  event.preventDefault();
  event.stopPropagation();
  const step = Math.max(about.value.clientHeight - 32, 32);
  about.value.scrollTop += down ? step : -step;
}

// The key that entered a field: held, it must not type or send there.
let entered: string | null = null;

// Before the fields, which would take these keys.
function capture(event: KeyboardEvent): void {
  page(event);
  if (event.isComposing) return;
  const take = (): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  if (event.repeat) {
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === entered) take();
    return;
  }
  entered = null;
  const element = event.target as HTMLElement;
  if (event.key !== 'Escape' || !isTextField(element)) return;
  // One Esc goes back to the row the field belongs to, its text kept there.
  const row = element.closest('[data-row]')?.querySelector<HTMLElement>('[data-enter]');
  if (row) row.focus();
  else if (element.closest('[data-ask]')) back();
  else return;
  take();
}

function keydown(event: KeyboardEvent): void {
  const key = event.key;
  if (event.ctrlKey || event.metaKey) {
    // Neither the browser's save nor a steer: there is no message here.
    if (key.toLowerCase() === 's' || key === 'Enter') event.preventDefault();
    return;
  }
  if (event.altKey || event.isComposing) return;
  const element = event.target as HTMLElement;
  const inGraph = element.closest('[data-testid="plan-approval"]') !== null;
  if (key === 'Escape') {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (asking.value) back();
    else if (inGraph) select(onFree.value ? rows.value.length : active.value);
    else props.series.leave();
    return;
  }
  if (inGraph) return;
  if (asking.value || isTextField(element)) return;
  if (graphDrawn.value && key.toLowerCase() === 'g' && !event.shiftKey) {
    event.preventDefault();
    planApproval.value?.focus();
    return;
  }
  if (isTyping(element)) return;
  if (isHeldPick(event)) {
    event.preventDefault();
    return;
  }
  const action = cardKey(event, {
    button: element.tagName === 'BUTTON',
    option: element.closest('.options') !== null,
    free: hasFree.value,
    onFree: onFree.value,
    back: walking.value && questionIndex.value > 0,
  });
  if (action === null) return;
  event.preventDefault();
  if (action === 'ignore') return;
  if (action === 'back') goBack();
  else if (action === 'write') {
    entered = key;
    write();
  } else if (action === 'choose') pick(active.value);
  else if ('step' in action) move(action.step);
  else if (action.row < rows.value.length) select(action.row);
}

function focused(event: FocusEvent): void {
  writing.value = isTextField(event.target as Element);
}

defineExpose({ focus });
</script>

<template>
  <section
    ref="root"
    class="dock"
    :class="{ 'with-plan': planAgent }"
    tabindex="-1"
    :aria-label="item.title"
    :aria-describedby="describedBy"
    data-testid="item-dock"
    :data-item="item.id"
    :data-type="item.type"
    @keydown="keydown"
    @keydown.capture="capture"
    @focusin="focused"
    @focusout="writing = false"
  >
    <header>
      <span class="title"
        ><span v-if="item.job" class="job">{{ item.job.title }} · </span>{{ item.title }}</span
      >
      <span class="position" data-testid="item-position"
        >{{ position.at }} of {{ position.of }}</span
      >
    </header>
    <div ref="about" class="about" @scroll="measure">
      <p v-if="walking && questions.length > 1" class="walk" data-testid="question-walk">
        <button v-if="questionIndex > 0" type="button" data-testid="question-back" @click="goBack">
          Back
        </button>
        <span data-testid="question-position"
          >{{ questionIndex + 1 }} of {{ questions.length }}</span
        >
      </p>
      <p v-if="walking && currentQuestion?.header" class="note" data-testid="question-header">
        {{ currentQuestion.header }}
      </p>
      <p v-if="multi" class="note" data-testid="question-multi">More than one can be picked</p>
      <p id="item-text" class="text" data-testid="item-text">
        <template v-for="(part, index) in lineParts(shownText)" :key="index"
          ><code v-if="part.code">{{ part.text }}</code
          ><template v-else>{{ part.text }}</template></template
        >
      </p>
      <p v-if="item.note" id="item-note" class="note wrap" data-testid="item-note">
        {{ visible(item.note) }}
      </p>
      <pre v-if="held.raw" data-testid="item-raw">{{ held.raw }}</pre>
      <div v-if="planAgent && modal" class="plan-slot">
        <PlanApproval
          ref="planApproval"
          :desk="desk"
          :modal="modal"
          :session="session"
          :agent="planAgent"
          :version="item.version"
          :unsaved="unsaved"
        />
      </div>

      <div v-if="target && thread" class="thread" data-testid="item-thread">
        <ol role="log" aria-live="polite">
          <ThreadItem
            v-for="message in messages"
            :key="message.id"
            :item="message"
            :waiting="() => false"
          />
          <li v-if="saying" class="saying" data-testid="item-saying">{{ saying }}</li>
        </ol>
        <QueuedMessages
          :messages="queueOf(thread)"
          :name="item.agent!"
          @withdraw="(id) => chat.withdraw(target!, id)"
        />
        <p v-if="item.thread?.proposal" data-testid="item-proposal">
          {{ item.agent }} proposes: <strong>{{ item.thread.proposal }}</strong>
        </p>
        <button
          v-if="discussing"
          type="button"
          class="link"
          data-testid="item-stop"
          @click="chat.interrupt(target)"
        >
          Stop {{ item.agent }}
        </button>
      </div>
    </div>

    <Destination
      v-if="item.destination"
      id="item-destination"
      :destination="item.destination"
      data-testid="item-destination"
    />

    <p
      v-if="overflows && !planAgent"
      class="hint more"
      :class="{ end: atEnd }"
      data-testid="item-more"
    >
      PgDn for more
    </p>
    <div ref="choices" class="choices" @scroll.capture="measureChoices">
      <form v-if="asking" class="ask" data-testid="item-ask" @submit.prevent="sendAsked">
        <p>{{ asking.label }}</p>
        <p v-if="asking.confirm" data-testid="item-confirm">{{ asking.confirm }}</p>
        <label v-for="ask in asking.ask" :key="ask.field">
          <span>{{ ask.label }}</span>
          <Select
            v-if="ask.choices"
            :value="fieldValue(ask)"
            :options="askOptions(ask.choices)"
            @change="writeField(ask.field, $event)"
            data-ask
            :data-testid="`ask-${ask.field}`"
          />
          <div v-else data-ask>
            <TextEditor
              :model-value="fieldValue(ask)"
              @update:model-value="(value) => writeField(ask.field, value)"
              :label="ask.label"
              :testid="`ask-${ask.field}`"
              plain
              enter-submits
              enter-only
              @submit="sendAsked"
            />
          </div>
        </label>
        <div class="buttons">
          <button
            type="submit"
            data-testid="ask-send"
            :data-ask="asking.ask.length === 0 || undefined"
            :disabled="locked || !asked"
          >
            Send
          </button>
          <button type="button" data-testid="ask-back" @click="back">Back</button>
        </div>
      </form>
      <OptionList
        v-else
        ref="options"
        :rows="rows"
        :active="onFree ? -1 : active"
        :disabled="locked"
        @pick="pick"
        @select="selected"
      />
    </div>

    <p v-if="cut" class="hint more" :class="{ end: below === 0 }" data-testid="item-below">
      {{ `${below} more · ↓` }}
    </p>

    <div
      v-if="hasFree"
      class="free"
      :class="{ active: onFree }"
      data-row
      @focusin="onFree = true"
      @click="write"
    >
      <button
        ref="freeKey"
        type="button"
        data-enter
        data-testid="item-free"
        :tabindex="onFree ? 0 : -1"
        :aria-current="onFree ? 'true' : undefined"
        :aria-label="`Write: ${item.freeText ?? 'Your own answer'}`"
        aria-keyshortcuts="i"
      >
        i
      </button>
      <TextEditor
        ref="field"
        v-model="written"
        :rows="1"
        :label="item.freeText ?? 'Your own answer'"
        placeholder="or type your answer"
        testid="item-text-field"
        plain
        enter-submits
        enter-only
        @submit="sendText"
      />
    </div>

    <p v-if="unsaved" class="stale" role="alert" data-testid="item-unsaved">
      Unsaved edit of this plan<template v-if="unsaved === 'elsewhere'"> in another window</template
      >: approving waits until it is saved or discarded · Ctrl+O
    </p>
    <p v-if="doing" class="stale" role="status" data-testid="item-doing">{{ doing }}</p>
    <p v-if="state.error" class="error" role="alert" data-testid="item-error">{{ state.error }}</p>
    <p v-if="state.frozen" class="stale" role="alert" data-testid="item-stale">
      {{ state.frozen === 'gone' ? GONE_NOTICE : CHANGED_NOTICE }}
      <template v-if="state.frozen === 'gone' && written.trim()">
        Your text goes to the drafts when you move on.
      </template>
    </p>
    <p class="hint" data-testid="item-hint">
      <template v-if="asking">Enter to send ·</template>
      <template v-else-if="writing">Enter to send · Shift+Enter for a new line ·</template>
      <template v-else-if="onFree">Enter to write ·</template>
      <template v-else-if="multi">Enter to pick · i to write ·</template>
      <template v-else-if="hasFree">Enter to select · i to write ·</template>
      <template v-else-if="item.options.length > 0">Enter to select ·</template>
      <template v-if="graphDrawn">{{ ' ' }}G for the graph ·</template>
      <template v-if="walking && questionIndex > 0 && !writing">Backspace to go back ·</template>
      <template v-if="item.detail && item.detail.type !== 'raw'">
        {{ ' ' }}
        <button type="button" data-testid="item-detail" @click="emit('detail', item)">
          Ctrl+O to read
        </button>
        ·
      </template>
      {{ ' ' }}
      <template v-if="asking">Esc to the options</template>
      <template v-else-if="writing">Esc to the choices</template>
      <template v-else>Esc to go back</template>
    </p>
  </section>
</template>

<style scoped>
.dock {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 80%;
  margin-block: 8px 10px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px 18px 14px;
  border: 1px solid #8a6420;
  border-radius: 14px;
  background: var(--panel-2);
  font-size: var(--fs-xl);
}
.dock > * {
  flex: none;
}
/* What is read gives way first, then many options: the field and the hints always show. */
.about,
.choices {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}
.about {
  flex: 0 100 auto;
  min-height: 1.7rem;
}
.dock.with-plan {
  flex: 1 1 auto;
  max-height: 100%;
  gap: 6px;
  padding: 10px 14px 8px;
}
.dock.with-plan .about {
  flex: 1 1 auto;
  min-height: 11rem;
  overflow: hidden;
  gap: 4px;
}
.dock.with-plan .note {
  max-height: 2.8em;
  overflow-y: auto;
}
.dock.with-plan .plan-slot {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.dock.with-plan .choices {
  min-height: 5.5rem;
}
.dock.with-plan .hint {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.choices {
  flex: 0 1 auto;
  min-height: 7rem;
}
.about > *,
.choices > * {
  flex: none;
}
.dock:focus {
  outline: none;
}
.dock:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  color: var(--muted);
  font-size: var(--fs-l);
}
.job {
  color: var(--accent);
  font-weight: 500;
}
.position {
  white-space: nowrap;
}
.walk {
  display: flex;
  gap: 12px;
  align-items: baseline;
  color: var(--muted);
  font-size: var(--fs);
}
.walk button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
}
p {
  margin: 0;
}
.text {
  font-size: 20px;
  line-height: 1.35;
  font-weight: 500;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
code {
  font-family: var(--mono);
}
.note {
  color: var(--fg-2);
  overflow-wrap: anywhere;
  font-size: var(--fs-l);
}
.wrap {
  white-space: pre-wrap;
}
pre {
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--bg);
  font-family: var(--mono);
  font-size: var(--fs-s);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.link {
  align-self: flex-start;
  padding: 2px 10px;
  font-size: var(--fs);
}
.hint button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
}
.hint button:hover {
  color: var(--fg-strong);
}
.thread ol {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.saying {
  align-self: flex-end;
  color: var(--muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ask,
.ask label {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ask .select {
  padding: 4px 8px;
}
.buttons {
  display: flex;
  gap: 8px;
}
.buttons button {
  padding: 2px 12px;
}
.free {
  display: flex;
  margin-top: -10px;
  gap: 12px;
  align-items: baseline;
  padding: 5px 12px;
  border-radius: 8px;
}
.free.active {
  background: #33363e;
}
.free.active > button:focus-visible {
  outline: none;
}
.free > button {
  flex: none;
  width: 12px;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
  color: var(--muted);
}
.free :deep(.cm-editor) {
  border: 0;
  background: none;
  outline: none;
}
.free :deep(.cm-content) {
  min-height: 1.5em;
  padding: 0;
}
.free .text-editor {
  flex: 1;
  min-width: 0;
}
.error {
  color: var(--danger);
}
.stale {
  color: var(--accent);
}
.more {
  text-align: right;
}
.more.end {
  visibility: hidden;
}
.hint {
  color: var(--muted);
  font-size: var(--fs);
}
</style>
