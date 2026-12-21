<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { PendingPermission } from '@rucher/protocol';
import { toolDetail, toolTarget } from '../chat/tools.ts';
import { ASK_USER_QUESTION, askAnswers, askedQuestions } from '../questions/questions.ts';
import type { Pupitre } from './store.ts';

// One permission a runner waits on, resolved in place; the main's AskUserQuestion is answered.
const props = defineProps<{ pupitre: Pupitre; permission: PendingPermission; who: string }>();

const questions = computed(() =>
  props.permission.tool === ASK_USER_QUESTION ? askedQuestions(props.permission.input) : null,
);
const picks = reactive<Record<string, string[]>>({});
const free = reactive<Record<string, string>>({});
const answers = computed(() => (questions.value ? askAnswers(questions.value, picks, free) : null));
const summary = computed(
  () => toolTarget(props.permission.input) ?? JSON.stringify(props.permission.input),
);
// Read whole before Allow: the summary cuts commands and keeps only a file's name.
const detail = computed(
  () => toolDetail(props.permission.input) ?? JSON.stringify(props.permission.input, null, 2),
);
const CAUSES = {
  mode: 'Asked by the permission mode',
  rule: 'Asked by a rule',
  question: 'A question',
  denials: 'Auto mode kept blocking',
  unchecked: 'Auto mode could not check',
} as const;
const cause = computed(() => (props.permission.cause ? CAUSES[props.permission.cause] : null));
const error = ref<string | null>(null);

async function resolve(
  decision: 'allow' | 'deny',
  given?: Record<string, string>,
  scope?: 'once' | 'session',
): Promise<void> {
  error.value = null;
  try {
    await props.pupitre.resolvePermission(props.permission.id, decision, given, scope);
  } catch (caught) {
    error.value = (caught as Error).message;
  }
}

function toggle(question: string, label: string, multi: boolean): void {
  const current = picks[question] ?? [];
  if (!multi) picks[question] = [label];
  else
    picks[question] = current.includes(label)
      ? current.filter((item) => item !== label)
      : [...current, label];
}

function picked(question: string, label: string): boolean {
  return picks[question]?.includes(label) ?? false;
}
</script>

<template>
  <div
    class="permission"
    :class="{ ask: questions }"
    :data-testid="`permission-${permission.id}`"
    :data-tool="permission.tool"
  >
    <template v-if="questions">
      <p class="who">{{ who }} asks</p>
      <fieldset
        v-for="(question, index) in questions"
        :key="question.question"
        :data-testid="`ask-question-${index + 1}`"
      >
        <legend>
          <span v-if="question.header" class="tag">{{ question.header }}</span>
          {{ question.question }}
        </legend>
        <label v-for="(option, optionIndex) in question.options" :key="option.label" class="option">
          <input
            :type="question.multiSelect ? 'checkbox' : 'radio'"
            :name="`${permission.id}-${index}`"
            :checked="picked(question.question, option.label)"
            :data-testid="`ask-option-${index + 1}-${optionIndex + 1}`"
            @change="toggle(question.question, option.label, question.multiSelect)"
          />
          <span>
            {{ option.label }}
            <span v-if="option.description" class="muted">· {{ option.description }}</span>
          </span>
        </label>
        <input
          v-model="free[question.question]"
          class="other"
          :aria-label="`Other answer to: ${question.question}`"
          placeholder="Other: your own answer"
          :data-testid="`ask-other-${index + 1}`"
        />
      </fieldset>
      <div class="buttons">
        <button
          type="button"
          class="primary"
          data-testid="ask-answer"
          :disabled="!answers"
          :aria-label="`Answer ${who}'s questions`"
          @click="answers && resolve('allow', answers)"
        >
          Answer
        </button>
        <button
          type="button"
          data-testid="ask-skip"
          :aria-label="`Skip ${who}'s questions`"
          @click="resolve('deny')"
        >
          Skip
        </button>
      </div>
    </template>
    <template v-else>
      <div class="line">
        <span class="who">{{ who }}</span>
        <code>{{ permission.tool }}</code>
        <pre data-testid="permission-detail">{{ detail }}</pre>
        <span v-if="cause" class="muted" data-testid="permission-cause">{{ cause }}</span>
        <span v-if="permission.reason" class="muted">{{ permission.reason }}</span>
      </div>
      <div class="buttons">
        <button
          type="button"
          class="primary"
          data-testid="permission-allow"
          :aria-label="`Allow ${who} ${permission.tool}: ${summary}`"
          @click="resolve('allow')"
        >
          Allow once
        </button>
        <button
          v-if="permission.sessionGrants?.length"
          type="button"
          data-testid="permission-allow-session"
          :aria-describedby="`grants-${permission.id}`"
          :aria-label="`Allow ${who} ${permission.tool} for the session: ${summary}`"
          @click="resolve('allow', undefined, 'session')"
        >
          Allow for session
        </button>
        <button
          type="button"
          data-testid="permission-deny"
          :aria-label="`Deny ${who} ${permission.tool}: ${summary}`"
          @click="resolve('deny')"
        >
          Deny
        </button>
      </div>
      <p
        v-if="permission.sessionGrants?.length"
        :id="`grants-${permission.id}`"
        class="grants muted"
        data-testid="permission-grants"
      >
        For the session: {{ permission.sessionGrants.join(', ') }}
      </p>
    </template>
    <p v-if="error" class="error" role="alert" :data-testid="`permission-error-${permission.id}`">
      {{ error }}
    </p>
  </div>
</template>

<style scoped>
.permission {
  border: 1px solid var(--border);
  border-left: 2px solid var(--warning);
  background: var(--panel-2);
  border-radius: 6px;
  padding: 8px 10px;
  margin: 4px 0 8px;
  font-size: var(--fs);
}
.ask {
  border-left-color: var(--accent);
}
.line {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.who,
.muted {
  color: var(--muted);
}
.who {
  margin: 0;
  font-family: var(--mono);
  font-size: var(--fs-s);
}
code,
pre {
  font-family: var(--mono);
  font-size: var(--fs-s);
  overflow-wrap: anywhere;
}
pre {
  margin: 0;
  white-space: pre-wrap;
  max-height: 16rem;
  overflow-y: auto;
  background: var(--field);
  border-radius: 4px;
  padding: 3px 6px;
}
fieldset {
  border: none;
  margin: 4px 0 0;
  padding: 0;
}
legend {
  font-weight: 600;
  padding: 0;
}
.tag {
  font-family: var(--mono);
  font-size: var(--fs-s);
  font-weight: normal;
  color: var(--muted);
  margin-right: 4px;
}
.option {
  display: flex;
  gap: 6px;
  align-items: baseline;
  margin-top: 3px;
  cursor: pointer;
}
.other {
  width: 100%;
  box-sizing: border-box;
  margin-top: 4px;
  font: inherit;
  background: var(--field);
  color: inherit;
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 2px 6px;
}
.grants {
  margin: 4px 0 0;
  font-family: var(--mono);
  font-size: var(--fs-s);
  overflow-wrap: anywhere;
}
.error {
  margin: 4px 0 0;
  color: var(--danger);
  font-size: var(--fs-s);
}
.buttons {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}
.buttons button {
  font: inherit;
  font-size: var(--fs-s);
  border: 1px solid var(--border-strong);
  background: transparent;
  color: var(--fg-2);
  border-radius: 4px;
  padding: 1px 10px;
  cursor: pointer;
}
.buttons .primary {
  border-color: var(--accent);
  color: var(--fg);
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--accent);
}
</style>
