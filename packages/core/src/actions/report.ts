import { RucherError } from '@rucher/protocol';
import type { Agent } from '@rucher/carnet';
import { FOR_MAIN_SECTIONS, PLAN_SECTIONS } from '../brief.ts';
import type { Carnet } from '../carnet.ts';
import { deliverablesOf } from '@rucher/carnet';
import { reportWithPlan } from '../plans.ts';
import { extractSection, planOutline } from '../report.ts';
import { requireOpenAgent } from './agents.ts';

export interface InjectInput {
  full?: boolean | undefined;
  section?: string | undefined;
}

export interface InjectResult {
  agent: Agent;
  text: string;
  // What was injected: the full report, the plan outline or the section's heading.
  part: string;
  lineCount: number;
}

// A plan's agent, even once promoted from it, injects its plan's outline by default.
function holdsPlan(carnet: Carnet, agent: Agent): boolean {
  if (deliverablesOf(agent).includes('plan')) return true;
  const from = agent.promotedFrom ? carnet.kinds().resolved.get(agent.promotedFrom) : undefined;
  const produces = from?.value.produces;
  return Array.isArray(produces) && produces.includes('plan');
}

// Inject only feeds the main: closing is its own step.
export function inject(
  carnet: Carnet,
  session: string,
  name: string,
  input: InjectInput,
): InjectResult {
  const agent = requireOpenAgent(carnet, session, name);
  const report = reportWithPlan(carnet, agent);
  if (report === undefined) {
    throw new RucherError('REPORT_MISSING', `${name} has no report to inject yet`);
  }
  const plan = !input.section && holdsPlan(carnet, agent);
  const names = input.section ? [input.section] : plan ? PLAN_SECTIONS : FOR_MAIN_SECTIONS;
  const outline = !input.full && !input.section && plan;
  let section = input.full ? report.trim() : extractSection(report, names);
  // Promoted and handed in again, the plan is in its versions only.
  if (section === undefined && plan) {
    const version = carnet.plans.latest(agent.id);
    section = version && extractSection(version.content, PLAN_SECTIONS);
  }
  const text = outline && section !== undefined ? planOutline(section) : section;
  if (text === undefined) {
    throw new RucherError(
      'SECTION_NOT_FOUND',
      `No "## ${names[0]}" section in ${name}'s report; pass section or full`,
    );
  }
  const lineCount = text.split('\n').length;
  const part = input.full ? 'full report' : outline ? 'plan outline' : (names[0] ?? '');
  carnet.events.log(session, {
    type: 'injected',
    agent: name,
    agentId: agent.id,
    note: `${part}, ${lineCount} lines`,
  });
  return { agent, text, part, lineCount };
}
