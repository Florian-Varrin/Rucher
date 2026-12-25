import { plannedSteps } from '@rucher/carnet';
import { type MethodResult, readSteps } from '@rucher/protocol';
import { parse } from 'yaml';

const YAML_BLOCK = /^ {0,3}(`{3,}|~{3,})[ \t]*ya?ml\b[^\n]*\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm;

type PlanSteps = Pick<MethodResult<'plan.show'>, 'steps' | 'problems'>;

const refused = (message: string): PlanSteps => ({
  problems: [{ step: null, field: 'steps', message }],
});

/** The first yaml block of a plan with a `steps` key; nothing for a plan without one. */
export function planSteps(content: string): PlanSteps {
  const block = [...content.replaceAll('\r\n', '\n').matchAll(YAML_BLOCK)]
    .map((match) => match[2]!)
    .find((text) => /^steps[ \t]*:/m.test(text));
  if (block === undefined) return {};
  let list: unknown;
  try {
    list = (parse(block) as { steps?: unknown } | null)?.steps;
  } catch (error) {
    return refused((error as Error).message.split('\n')[0]!);
  }
  if (!Array.isArray(list)) return refused('is not a list');
  const { steps, problems } = readSteps(list);
  return problems.length > 0 ? { problems } : { steps: plannedSteps(steps) };
}
