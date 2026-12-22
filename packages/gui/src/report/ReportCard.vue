<script setup lang="ts">
import TextEditor from '../ui/TextEditor.vue';
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import type { AgentMode, NextOptionData, ReportSummaryData } from '@rucher/protocol';
import { closesPanel, isHeldPick } from '../center/center.ts';
import { isTyping } from '../shell/commands.ts';
import type { Desk } from '../desk/store.ts';
import { statusEmoji } from '../desk/status.ts';
import { markdownBlocks } from './markdown.ts';
import { firstOption, movedOption, typedOption } from './options.ts';
import { createReport } from './store.ts';

// agent null: the first agent waiting on the supervisor, as /rucher:next without a name.
const props = defineProps<{
  desk: Desk;
  session: string;
  agent: string | null;
  // Under the main's chat: the report folds away until asked for.
  dock?: boolean;
  // An option already chosen, as it is typed: carried out once the report is read.
  pick?: string | undefined;
  // Changes when the card is asked for again while it shows.
  asked?: number | undefined;
}>();
const emit = defineEmits<{
  close: [];
  // A gesture carried out: the card gives way to the line, so nothing under it stays covered.
  done: [line: string];
  answer: [agent: string];
  triage: [agent: string];
  proposal: [id: number];
}>();
const report = createReport(props.desk);

type Step =
  | { type: 'options' }
  | { type: 'promote'; option: NextOptionData }
  | { type: 'send-back'; option: NextOptionData };

interface Done {
  type: 'done';
  line: string;
}

const root = ref<HTMLElement | null>(null);
const state = reactive({
  summary: null as ReportSummaryData | null,
  loaded: false,
  busy: false,
  error: null as string | null,
  step: { type: 'options' } as Step,
  text: '',
  modify: '',
  promote: {
    // null: as the agent ran, which the server decides.
    mode: null as AgentMode | null,
    mission: '',
    repo: '',
    repos: [] as string[],
    forkUnavailable: null as string | null,
    // What the server asked for once it needed more.
    asked: null as string | null,
  },
});

const expanded = ref(!props.dock);
const name = computed(() => state.summary?.agent.name ?? props.agent);
const options = computed(() => state.summary?.options ?? []);
// The option Enter validates, wherever the focus is in the card.
const active = ref(0);
// Its own title repeats the card's.
const planBlocks = computed(() => {
  const document = state.summary?.plan?.document;
  if (!document) return null;
  const blocks = markdownBlocks(document);
  return blocks[0]?.type === 'heading' && blocks[0].level === 1 ? blocks.slice(1) : blocks;
});

async function focusFirst(): Promise<void> {
  await nextTick();
  const target = root.value?.querySelector<HTMLElement>(
    '.options button.active, [data-autofocus], .done button',
  );
  (target?.querySelector<HTMLElement>('.cm-content') ?? target ?? root.value)?.focus();
}

function backToOptions(): void {
  state.step = { type: 'options' };
  void focusFirst();
}

async function load(): Promise<void> {
  try {
    state.summary = await report.load(props.session, props.agent);
    active.value = firstOption(options.value);
    state.error = null;
  } catch (error) {
    state.error = (error as Error).message;
  }
  state.loaded = true;
}

async function run(gesture: () => Promise<Step | Done | null>): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  try {
    const next = await gesture();
    state.error = null;
    if (next?.type === 'done') {
      emit('done', next.line);
      return;
    }
    if (next) state.step = next;
  } catch (error) {
    state.error = (error as Error).message;
  } finally {
    state.busy = false;
    void focusFirst();
  }
}

async function openPromote(option: NextOptionData): Promise<Step> {
  Object.assign(state.promote, { mode: null, mission: '', repo: '', repos: [], asked: null });
  state.promote.forkUnavailable = null;
  const { forkUnavailable } = await report.promotion(props.session, option.kind!);
  state.promote.forkUnavailable = forkUnavailable;
  return { type: 'promote', option };
}

// What the server did with the option, or where the supervisor goes on.
function carry(
  option: NextOptionData,
  extras: { text?: string; mode?: AgentMode | null; mission?: string; repo?: string } = {},
): Promise<void> {
  return run(async () => {
    const result = await report.next(props.session, name.value!, option, extras);
    switch (result.open) {
      case 'questions':
        emit('answer', name.value!);
        return null;
      case 'triage':
        emit('triage', name.value!);
        return null;
      case 'proposal':
        if (result.proposal) emit('proposal', result.proposal);
        return null;
      case 'promote': {
        const { repos } = await report.promotion(props.session, option.kind!);
        state.promote.repos = repos;
        state.promote.asked = result.done;
        return { type: 'promote', option };
      }
      default:
        return { type: 'done', line: result.done };
    }
  });
}

async function pick(option: NextOptionData): Promise<void> {
  if (!name.value || state.busy) return;
  if (option.type === 'promote') {
    await run(() => openPromote(option));
    return;
  }
  if (option.type === 'send-back') {
    state.text = '';
    state.step = { type: 'send-back', option };
    void focusFirst();
    return;
  }
  await carry(option);
}

function sendModify(): Promise<void> | undefined {
  const text = state.modify.trim();
  const agent = name.value;
  if (!text || !agent) return;
  state.modify = '';
  return run(async () => {
    return { type: 'done', line: await report.modify(props.session, agent, text) };
  });
}

function shortcut(event: KeyboardEvent): void {
  if (closesPanel(event)) {
    event.preventDefault();
    emit('close');
    return;
  }
  if (isHeldPick(event) && !isTyping(event.target)) {
    event.preventDefault();
    return;
  }
  if (state.step.type !== 'options' || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement | null;
  if (isTyping(target)) return;
  const next = movedOption(event.key, active.value, options.value.length);
  if (next !== null) {
    event.preventDefault();
    active.value = next;
    void focusFirst();
    return;
  }
  // On a button, Enter is its own click.
  const chosen =
    event.key === 'Enter' && target === root.value ? active.value : Number(event.key) - 1;
  const option = options.value[chosen];
  if (option) {
    event.preventDefault();
    void pick(option);
  }
}

async function show(): Promise<void> {
  await load();
  if (props.pick && state.summary) {
    const option = typedOption(options.value, props.pick);
    if (option) return pick(option);
    state.error = `${props.pick} is not offered now.`;
  }
  await focusFirst();
}

onMounted(show);
watch(
  () => props.asked,
  () => {
    if (state.busy) return;
    state.step = { type: 'options' };
    void show();
  },
);
</script>

<template>
  <section
    ref="root"
    :class="['card', { dock }]"
    tabindex="-1"
    data-testid="report-card"
    aria-labelledby="report-title"
    @keydown="shortcut"
  >
    <header>
      <h2 v-if="dock" id="report-title" class="dock-title">
        <template v-if="name">{{ name }} · </template>Report read? Next:
        <button
          v-if="state.summary"
          type="button"
          class="toggle"
          data-testid="report-full"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          {{ expanded ? 'hide the report' : 'full report' }}
        </button>
      </h2>
      <h2 v-else id="report-title">
        <template v-if="state.summary">
          <span aria-hidden="true">{{ statusEmoji(state.summary.agent.status) }}</span>
          {{ state.summary.agent.name }}
          <span class="muted"
            >[{{ state.summary.agent.abbr }}] {{ state.summary.agent.action }}</span
          >
          <span v-if="state.summary.agent.runTag" class="run" data-testid="report-run">{{
            state.summary.agent.runTag
          }}</span>
        </template>
        <template v-else>Next action{{ agent ? ` of ${agent}` : '' }}</template>
      </h2>
    </header>

    <p v-if="state.error" class="error" role="alert" data-testid="report-error">
      {{ state.error }}
    </p>

    <p v-if="state.loaded && !state.summary && !state.error" data-testid="report-none">
      No agent waits on you.
    </p>

    <section v-if="state.summary && expanded" class="summary" data-testid="report-summary">
      <p v-if="state.summary.step" class="muted" data-testid="report-step">
        Workflow {{ state.summary.step.run.name }} (run {{ state.summary.step.run.id }}): step
        {{ state.summary.step.index + 1 }}/{{ state.summary.step.run.steps.length }}
      </p>
      <template v-if="state.summary.blocked">
        <h3>Blocked: {{ state.summary.agent.blockedCause ?? 'no cause' }}</h3>
        <pre>{{ state.summary.blocked.join('\n') }}</pre>
      </template>
      <template v-if="state.summary.report">
        <h3>Summary</h3>
        <pre>{{ state.summary.report.forMain.join('\n') }}</pre>
        <template v-if="state.summary.report.gaps.length">
          <h3>Gaps</h3>
          <pre>{{ state.summary.report.gaps.join('\n') }}</pre>
        </template>
      </template>
      <div v-if="planBlocks" class="document" data-testid="report-plan">
        <template v-for="(block, index) in planBlocks" :key="index">
          <h3 v-if="block.type === 'heading' && block.level <= 2">{{ block.text }}</h3>
          <h4 v-else-if="block.type === 'heading'">{{ block.text }}</h4>
          <pre
            v-else-if="block.type === 'code'"
            class="code"
            :style="{ marginLeft: `${block.indent}ch` }"
            >{{ block.text }}</pre>
          <component
            :is="block.ordered ? 'ol' : 'ul'"
            v-else-if="block.type === 'list'"
            class="text"
          >
            <li v-for="(item, at) in block.items" :key="at">{{ item }}</li>
          </component>
          <p v-else-if="block.type === 'text'" class="text">{{ block.text }}</p>
        </template>
      </div>
      <template v-else-if="state.summary.plan">
        <h3>Understanding</h3>
        <pre>{{ state.summary.plan.understanding.join('\n') }}</pre>
        <template v-if="state.summary.plan.steps.length">
          <h3>Plan</h3>
          <pre>{{ state.summary.plan.steps.join('\n') }}</pre>
        </template>
      </template>
      <p v-if="state.summary.questions" data-testid="report-questions">
        Questions: {{ state.summary.questions.open }} open of {{ state.summary.questions.total }}
      </p>
      <template v-if="state.summary.findings">
        <h3>Findings</h3>
        <pre v-if="state.summary.findings.verdict.length">{{
          state.summary.findings.verdict.join('\n')
        }}</pre>
        <p>
          {{ state.summary.findings.pending.blocking }} blocking ·
          {{ state.summary.findings.pending.to_fix }} to fix ·
          {{ state.summary.findings.pending.suggestion }} suggestions
          <template v-if="state.summary.findings.deferred">
            · {{ state.summary.findings.deferred }} deferred
          </template>
        </p>
      </template>
      <template v-if="state.summary.worktree">
        <p v-if="state.summary.worktree.nothingToApply" data-testid="report-nothing-to-apply">
          {{ state.summary.worktree.nothingToApply }}
        </p>
        <template v-if="state.summary.worktree.done.length">
          <h3>Done</h3>
          <pre>{{ state.summary.worktree.done.join('\n') }}</pre>
        </template>
        <template v-if="state.summary.worktree.deviations.length">
          <h3>Deviations</h3>
          <pre>{{ state.summary.worktree.deviations.join('\n') }}</pre>
        </template>
        <template v-if="state.summary.worktree.risks.length">
          <h3>Risks</h3>
          <pre>{{ state.summary.worktree.risks.join('\n') }}</pre>
        </template>
        <p v-if="state.summary.worktree.commitMessage.length">
          Commit message: <code>{{ state.summary.worktree.commitMessage[0] }}</code>
        </p>
      </template>
      <pre v-if="state.summary.excerpt">{{ state.summary.excerpt.join('\n') }}</pre>
      <p v-if="state.summary.recommendedThen" data-testid="report-recommended">
        Recommended next: {{ state.summary.recommendedThen.then }} ({{
          state.summary.recommendedThen.reason
        }})
      </p>
      <p class="path muted">{{ state.summary.reportPath }}</p>
    </section>

    <template v-if="state.summary && state.step.type === 'options'">
      <ol class="options" aria-label="Next actions" data-testid="report-options">
        <li v-for="(option, index) in options" :key="option.label">
          <button
            type="button"
            :class="{ recommended: option.recommended, active: index === active }"
            :tabindex="index === active ? 0 : -1"
            :data-testid="`report-option-${option.type}`"
            :aria-keyshortcuts="String(index + 1)"
            :disabled="state.busy"
            @focus="active = index"
            @click="pick(option)"
          >
            <kbd aria-hidden="true">{{ index + 1 }}</kbd> {{ option.label
            }}{{ option.recommended ? ' (Recommended)' : '' }}
          </button>
        </li>
      </ol>
      <form class="free" @submit.prevent="sendModify">
        <TextEditor
          v-model="state.modify"
          label="Changes to ask for"
          placeholder="Modify: the changes to ask for · Ctrl+Enter sends them"
          testid="report-modify"
          @submit="sendModify"
        />
        <div class="actions">
          <button
            type="submit"
            data-testid="report-modify-send"
            :disabled="state.busy || !state.modify.trim()"
          >
            Modify
          </button>
        </div>
      </form>
    </template>

    <form
      v-else-if="state.step.type === 'promote'"
      class="free"
      data-testid="report-promote"
      @submit.prevent="
        carry((state.step as { option: NextOptionData }).option, {
          mode: state.promote.mode,
          mission: state.promote.mission,
          repo: state.promote.repo,
        })
      "
    >
      <p>{{ name }} continues as {{ state.step.option.kind }}.</p>
      <p v-if="state.promote.asked" class="muted" data-testid="promote-asked">
        {{ state.promote.asked }}
      </p>
      <fieldset class="modes">
        <legend>Mode</legend>
        <label>
          <input v-model="state.promote.mode" type="radio" :value="null" data-autofocus />
          as it ran
        </label>
        <label :title="state.promote.forkUnavailable ?? undefined">
          <input
            v-model="state.promote.mode"
            type="radio"
            value="fork"
            :disabled="state.promote.forkUnavailable !== null"
          />
          fork
        </label>
        <label>
          <input
            v-model="state.promote.mode"
            type="radio"
            value="cold"
            data-testid="promote-cold"
          />
          cold
        </label>
      </fieldset>
      <TextEditor
        v-if="state.promote.mode !== 'fork'"
        v-model="state.promote.mission"
        :rows="3"
        label="Mission"
        :placeholder="
          state.promote.mode === 'cold'
            ? 'Mission: what it should do, since it will not see the conversation'
            : 'Mission, if it continues cold'
        "
        testid="promote-mission"
      />
      <label v-if="state.promote.repos.length" class="field">
        <span>Repo</span>
        <select v-model="state.promote.repo" data-testid="promote-repo">
          <option value="" disabled>Pick one</option>
          <option v-for="repo in state.promote.repos" :key="repo" :value="repo">{{ repo }}</option>
        </select>
      </label>
      <div class="actions">
        <button
          type="submit"
          class="recommended"
          data-testid="promote-send"
          :disabled="state.busy || (state.promote.repos.length > 0 && !state.promote.repo)"
        >
          Promote
        </button>
        <button type="button" @click="backToOptions">Back</button>
      </div>
    </form>

    <form
      v-else-if="state.step.type === 'send-back'"
      class="free"
      @submit.prevent="
        carry((state.step as { option: NextOptionData }).option, { text: state.text })
      "
    >
      <p>{{ state.step.option.label }}: what {{ state.step.option.target }} should rework.</p>
      <TextEditor
        v-model="state.text"
        :rows="3"
        label="What to rework"
        testid="send-back-text"
        data-autofocus
      />
      <div class="actions">
        <button
          type="submit"
          class="recommended"
          data-testid="send-back-send"
          :disabled="state.busy || (!state.step.option.round && !state.text.trim())"
        >
          Send back
        </button>
        <button type="button" @click="backToOptions">Back</button>
      </div>
    </form>

    <div v-if="state.loaded && !state.summary" class="done">
      <button type="button" @click="emit('close')">Close</button>
    </div>
  </section>
</template>

<style scoped>
.card.dock {
  max-height: 55%;
  overflow-y: auto;
  flex: none;
  padding: 8px 12px;
  background: var(--panel-2);
  border-top: 1px solid var(--border-strong);
}
.dock-title {
  display: flex;
  gap: 10px;
  align-items: baseline;
  font-weight: 500;
  color: var(--fg-2);
}
.toggle {
  padding: 1px 8px;
  font-size: var(--fs-s);
  background: transparent;
}
.dock .options {
  flex-direction: row;
  flex-wrap: wrap;
  margin-top: 6px;
}
.dock .options button {
  width: auto;
}
.card {
  padding: 16px 20px;
  font-size: var(--fs);
}
header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
h2 {
  margin: 0;
  font-size: var(--fs-l);
}
h3 {
  margin: 12px 0 4px;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted-2);
}
.muted {
  color: var(--muted);
  font-weight: normal;
}
.run {
  font-family: var(--mono);
  font-size: var(--fs-s);
  font-weight: normal;
  color: var(--muted);
}
pre {
  margin: 0;
  white-space: pre-wrap;
  font-family: inherit;
}
.summary p {
  margin: 0.4rem 0 0;
}
.document .text {
  white-space: pre-wrap;
}
.document h4 {
  margin: 0.5rem 0 0.2rem;
  font-size: 0.9rem;
}
.document .code {
  margin-top: 0.3rem;
  padding: 0.3rem 0.5rem;
  font-family: var(--mono);
  font-size: var(--fs-s);
  background: var(--field);
  border-radius: 4px;
  overflow-x: auto;
}
.path {
  font-family: var(--mono);
  font-size: var(--fs-s);
}
.options {
  list-style: none;
  margin: 0.8rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.options button {
  font: inherit;
  width: 100%;
  text-align: left;
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 6px;
  padding: 0.35rem 0.6rem;
  cursor: pointer;
}
.options button:hover {
  background: var(--hover);
}
.card:focus {
  outline: none;
}
.card:focus .options button.active,
.options button:focus {
  background: var(--selected);
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.recommended {
  border-color: var(--accent) !important;
}
kbd {
  font-family: var(--mono);
  font-size: var(--fs-s);
  color: var(--muted);
  margin-right: 0.3rem;
}
.free .text-editor {
  margin-top: 0.6rem;
}
.field select {
  width: 100%;
  box-sizing: border-box;
  margin-top: 0.6rem;
  font: inherit;
  background: var(--field);
  color: inherit;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.4rem;
}
.modes {
  display: flex;
  gap: 0.8rem;
  border: none;
  padding: 0;
  margin: 0.4rem 0 0;
}
.modes legend {
  float: left;
  margin-right: 0.4rem;
  color: var(--muted);
}
.actions {
  display: flex;
  gap: 0.4rem;
  margin-top: 0.6rem;
}
.actions button,
.done button {
  font: inherit;
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 4px;
  padding: 0.2rem 0.7rem;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--focus);
}
.error {
  color: var(--danger);
}
.done p {
  margin: 0.8rem 0;
}
</style>
