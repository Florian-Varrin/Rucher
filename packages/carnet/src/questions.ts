import { agentIdOf, requireAgentId } from './agents.ts';
import { type Ctx, nowIso } from './context.ts';
import { CarnetError } from './errors.ts';

export const MAX_ALTERNATIVES = 3;

export interface QuestionInput {
  text: string;
  context?: string | undefined;
  recommendation: string;
  alternatives?: readonly string[] | undefined;
}

export interface Question {
  n: number;
  total: number;
  text: string;
  context: string | null;
  recommendation: string;
  alternatives: string[];
  answer: string | null;
  answeredAt: string | null;
}

export interface AnswerInput {
  n: number;
  answer: string;
}

interface QuestionRow {
  n: number;
  text: string;
  context: string | null;
  recommendation: string;
  alternatives: string;
  answer: string | null;
  answered_at: string | null;
}

export function listQuestions(
  ctx: Ctx,
  session: string,
  agent: string,
  openOnly = false,
): Question[] {
  const id = agentIdOf(ctx, session, agent);
  return id === undefined ? [] : questionsOf(ctx, id, openOnly);
}

export function questionsOf(ctx: Ctx, id: number, openOnly = false): Question[] {
  const rows = ctx.db
    .prepare('SELECT * FROM agent_questions WHERE agent_id = ? ORDER BY n')
    .all(id) as unknown as QuestionRow[];
  const total = rows.length;
  return rows
    .filter((row) => !openOnly || row.answer === null)
    .map((row) => ({
      n: row.n,
      total,
      text: row.text,
      context: row.context,
      recommendation: row.recommendation,
      alternatives: JSON.parse(row.alternatives) as string[],
      answer: row.answer,
      answeredAt: row.answered_at,
    }));
}

// A revised plan replaces the questions still open; answered ones stay, so numbering goes on.
export function addQuestions(
  ctx: Ctx,
  session: string,
  agent: string,
  inputs: readonly QuestionInput[],
): Question[] {
  for (const input of inputs) {
    if ((input.alternatives?.length ?? 0) > MAX_ALTERNATIVES) {
      throw new CarnetError(
        'INVALID_QUESTIONS',
        `A question takes at most ${MAX_ALTERNATIVES} alternatives; list more in its text`,
      );
    }
  }
  const id = requireAgentId(ctx, session, agent);
  ctx.db.prepare('DELETE FROM agent_questions WHERE agent_id = ? AND answer IS NULL').run(id);
  const last = ctx.db
    .prepare('SELECT COALESCE(MAX(n), 0) AS n FROM agent_questions WHERE agent_id = ?')
    .get(id) as { n: number };
  const insert = ctx.db.prepare(
    `INSERT INTO agent_questions (agent_id, n, text, context, recommendation, alternatives)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  inputs.forEach((input, index) => {
    insert.run(
      id,
      last.n + index + 1,
      input.text.trim(),
      input.context?.trim() || null,
      input.recommendation.trim(),
      JSON.stringify(input.alternatives ?? []),
    );
  });
  return listQuestions(ctx, session, agent);
}

export function answerQuestions(
  ctx: Ctx,
  session: string,
  agent: string,
  answers: readonly AnswerInput[],
): Question[] {
  const known = new Set(listQuestions(ctx, session, agent).map((question) => question.n));
  const missing = answers.filter((answer) => !known.has(answer.n)).map((answer) => answer.n);
  if (missing.length) {
    throw new CarnetError(
      'QUESTION_NOT_FOUND',
      `No question ${missing.join(', ')} for ${agent}; agent_questions lists them`,
    );
  }
  const id = requireAgentId(ctx, session, agent);
  const at = nowIso(ctx);
  const update = ctx.db.prepare(
    'UPDATE agent_questions SET answer = ?, answered_at = ? WHERE agent_id = ? AND n = ?',
  );
  for (const answer of answers) update.run(answer.answer.trim(), at, id, answer.n);
  return listQuestions(ctx, session, agent);
}

export function renderQuestions(questions: readonly Question[]): string {
  const blocks = questions.map((question) => {
    const lines = [`${question.n}. ${question.text}`];
    if (question.context) lines.push(`   Context: ${question.context}`);
    lines.push(`   Recommendation: ${question.recommendation}`);
    if (question.alternatives.length) {
      lines.push(`   Alternatives: ${question.alternatives.join(' · ')}`);
    }
    return lines.join('\n');
  });
  return `## Questions\n\n${blocks.join('\n')}`;
}
