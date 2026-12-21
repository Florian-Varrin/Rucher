<script setup lang="ts">
import TextEditor from '../ui/TextEditor.vue';
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import type { AgentMode, ReportSummaryData } from '@rucher/protocol';
import { closesPanel } from '../center/center.ts';
import { isTyping } from '../shell/commands.ts';
import type { Desk } from '../desk/store.ts';
import { runTag, statusEmoji } from '../desk/status.ts';
import { markdownBlocks } from './markdown.ts';
import {
  applyMessage,
  commitMessage,
  INJECTED_NOTE,
  injectedLine,
  type NextOption,
  nextOptions,
  RESUME_MESSAGE,
  spawnPreset,
  summarizeMessage,
} from './next.ts';

// agent null: the first agent waiting on the human, as /rucher:next without a name.
const props = defineProps<{
  desk: Desk;
  session: string;
  agent: string | null;
  // Under the main's chat: the report folds away until asked for.
  dock?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  // A gesture carried out: the card gives way to the line, so nothing under it stays covered.
  done: [line: string];
  answer: [agent: string];
  triage: [agent: string];
  spawn: [preset: { pick: string; workflowRun: number | null; target: string | null }];
  inMain: [text: string];
}>();

type Step =
  | { type: 'options' }
  | { type: 'message'; text: string }
  | { type: 'promote'; kind: string }
  | { type: 'send-back'; target: string }
  // message: the main's summary to ask for once Close or Later is chosen.
  | { type: 'injected'; line: string; message: string | null };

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
  },
});

const expanded = ref(!props.dock);
const name = computed(() => state.summary?.agent.name ?? props.agent);
const options = computed(() => (state.summary ? nextOptions(state.summary) : []));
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
    'button.recommended, [data-autofocus], .done button',
  );
  (target?.querySelector<HTMLElement>('.cm-content') ?? target)?.focus();
}

async function load(): Promise<void> {
  try {
    const { summary } = await props.desk.request('agent.report', {
      session: props.session,
      ...(props.agent ? { agent: props.agent } : {}),
    });
    state.summary = summary;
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

async function closeAgent(reason?: string): Promise<string> {
  const { sandboxRemoved } = await props.desk.request('agent.close', {
    session: props.session,
    agent: name.value!,
    ...(reason ? { reason } : {}),
  });
  return `${name.value} closed${sandboxRemoved ? ', its sandbox removed' : ''}.`;
}

function close(reason?: string): Promise<void> {
  return run(async () => ({ type: 'done', line: await closeAgent(reason) }));
}

function modify(agent: string, text: string, line: string): Promise<void> {
  return run(async () => {
    await props.desk.request('agent.modify', { session: props.session, agent, text });
    return { type: 'done', line };
  });
}

function inject(summarize: boolean): Promise<void> {
  return run(async () => {
    const result = await props.desk.request('agent.inject', {
      session: props.session,
      agent: name.value!,
    });
    return {
      type: 'injected',
      line: injectedLine(name.value!, result.lineCount),
      message: summarize ? summarizeMessage(name.value!, result.part) : null,
    };
  });
}

async function openPromote(kind: string): Promise<void> {
  state.step = { type: 'promote', kind };
  Object.assign(state.promote, { mode: null, mission: '', repo: '', repos: [] });
  state.promote.forkUnavailable = null;
  try {
    const suggestion = await props.desk.request('launch.suggest', {
      session: props.session,
      kind,
    });
    // A worktree it already has is kept: no repo to pick.
    const needsRepo = suggestion.repos.length > 0 && !state.summary?.agent.sandbox;
    state.promote.repos = needsRepo && suggestion.repos.length > 1 ? suggestion.repos : [];
    state.promote.forkUnavailable = suggestion.forkUnavailable;
  } catch (error) {
    state.error = (error as Error).message;
  }
  void focusFirst();
}

function promote(kind: string): Promise<void> {
  const { mode, mission, repo } = state.promote;
  return run(async () => {
    const result = await props.desk.request('agent.promote', {
      session: props.session,
      agent: name.value!,
      kind,
      ...(mode ? { mode } : {}),
      ...(mission.trim() ? { mission: mission.trim() } : {}),
      ...(repo ? { repo } : {}),
    });
    return {
      type: 'done',
      line: result.replaced
        ? `${result.agent.name} starts as ${kind} (cold), ${result.replaced} closes.`
        : `${name.value} continues as ${kind} (${result.mode}).`,
    };
  });
}

async function pick(option: NextOption): Promise<void> {
  const agent = name.value;
  if (!agent || state.busy) return;
  switch (option.type) {
    case 'answer':
      emit('answer', agent);
      return;
    case 'triage':
      emit('triage', agent);
      return;
    case 'later':
      emit('close');
      return;
    case 'close':
      return close(
        state.summary?.agent.status === 'blocked'
          ? (state.summary.agent.blockedCause ?? undefined)
          : undefined,
      );
    case 'resume':
      return modify(agent, RESUME_MESSAGE, `${agent} resumes.`);
    case 'inject':
      return inject(false);
    case 'summarize':
      return inject(true);
    case 'apply':
    case 'commit':
      state.text = option.type === 'apply' ? applyMessage(agent) : commitMessage(agent);
      state.step = { type: 'message', text: state.text };
      void focusFirst();
      return;
    case 'promote':
      return openPromote(option.kind!);
    case 'spawn':
      emit(
        'spawn',
        spawnPreset(option, { name: agent, sandbox: state.summary?.agent.sandbox ?? null }),
      );
      return;
    case 'send-back':
      state.text = '';
      state.step = { type: 'send-back', target: option.target! };
      void focusFirst();
      return;
  }
}

function sendModify(): Promise<void> | undefined {
  const text = state.modify.trim();
  if (!text || !name.value) return;
  state.modify = '';
  return modify(name.value, text, `${name.value} revises its work.`);
}

async function finishInjected(closeIt: boolean, message: string | null): Promise<void> {
  if (!message) {
    if (closeIt) await close(INJECTED_NOTE);
    else emit('close');
    return;
  }
  if (closeIt) {
    await run(async () => {
      await closeAgent(INJECTED_NOTE);
      return null;
    });
    if (state.error) return;
  }
  emit('inMain', message);
}

function shortcut(event: KeyboardEvent): void {
  if (closesPanel(event)) {
    event.preventDefault();
    emit('close');
    return;
  }
  if (state.step.type !== 'options' || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement | null;
  if (isTyping(target)) return;
  const option = options.value[Number(event.key) - 1];
  if (option) {
    event.preventDefault();
    void pick(option);
  }
}

onMounted(() => {
  void load().then(focusFirst);
});
</script>

<template>
  <section
    ref="root"
    :class="['card', { dock }]"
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
          <span v-if="runTag(state.summary.agent)" class="run" data-testid="report-run">{{
            runTag(state.summary.agent)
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
        <h3>For the main</h3>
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
            :class="{ recommended: option.recommended }"
            :data-testid="`report-option-${option.type}`"
            :aria-keyshortcuts="String(index + 1)"
            :disabled="state.busy"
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
      v-else-if="state.step.type === 'message'"
      class="free"
      @submit.prevent="emit('inMain', state.text)"
    >
      <p>The main does it until the server applies: this message goes to it.</p>
      <TextEditor v-model="state.text" label="Message to the main" testid="report-main-message" />
      <div class="actions">
        <button
          type="submit"
          class="recommended"
          data-testid="report-ask-main"
          :disabled="!state.text.trim()"
        >
          Ask the main
        </button>
        <button type="button" @click="state.step = { type: 'options' }">Back</button>
      </div>
    </form>

    <form
      v-else-if="state.step.type === 'promote'"
      class="free"
      data-testid="report-promote"
      @submit.prevent="promote((state.step as { kind: string }).kind)"
    >
      <p>{{ name }} continues as {{ state.step.kind }}.</p>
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
          :disabled="
            state.busy ||
            (state.promote.mode === 'cold' && !state.promote.mission.trim()) ||
            (state.promote.repos.length > 0 && !state.promote.repo)
          "
        >
          Promote
        </button>
        <button type="button" @click="state.step = { type: 'options' }">Back</button>
      </div>
    </form>

    <form
      v-else-if="state.step.type === 'send-back'"
      class="free"
      @submit.prevent="
        modify(
          (state.step as { target: string }).target,
          state.text.trim(),
          `${(state.step as { target: string }).target} reworks it.`,
        )
      "
    >
      <p>What {{ state.step.target }} should rework:</p>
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
          :disabled="state.busy || !state.text.trim()"
        >
          Send back
        </button>
        <button type="button" @click="state.step = { type: 'options' }">Back</button>
      </div>
    </form>

    <div v-else-if="state.step.type === 'injected'" class="done" data-testid="report-injected">
      <p>{{ state.step.line }}</p>
      <p v-if="state.step.message" class="muted">Then the main summarizes it.</p>
      <div class="actions">
        <button
          type="button"
          class="recommended"
          data-testid="injected-close"
          :disabled="state.busy"
          @click="finishInjected(true, (state.step as { message: string | null }).message)"
        >
          Close {{ name }} (Recommended)
        </button>
        <button
          type="button"
          data-testid="injected-later"
          @click="finishInjected(false, (state.step as { message: string | null }).message)"
        >
          Later
        </button>
      </div>
    </div>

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
  font-size: 0.85rem;
  background: var(--field);
  border-radius: 4px;
  overflow-x: auto;
}
.path {
  font-family: var(--mono);
  font-size: 0.75rem;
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
.recommended {
  border-color: var(--accent) !important;
}
kbd {
  font-family: var(--mono);
  font-size: 0.75rem;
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
  outline: 2px solid var(--accent);
}
.error {
  color: var(--danger);
}
.done p {
  margin: 0.8rem 0;
}
</style>
