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

function wantedSections(carnet: Carnet, agent: Agent, section?: string) {
  const plan = !section && holdsPlan(carnet, agent);
  return { plan, names: section ? [section] : plan ? PLAN_SECTIONS : FOR_MAIN_SECTIONS };
}

// Promoted and handed in again, the plan is in its versions only.
function sectionText(
  carnet: Carnet,
  agent: Agent,
  report: string,
  section?: string,
): string | undefined {
  const { plan, names } = wantedSections(carnet, agent, section);
  const found = extractSection(report, names);
  if (found !== undefined || !plan) return found;
  const version = carnet.plans.latest(agent.id);
  return version && extractSection(version.content, PLAN_SECTIONS);
}

/** Whether an inject that names no section has something to give. */
export function hasInjectable(carnet: Carnet, agent: Agent, report: string | undefined): boolean {
  return report !== undefined && sectionText(carnet, agent, report) !== undefined;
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
  const { plan, names } = wantedSections(carnet, agent, input.section);
  const outline = !input.full && !input.section && plan;
  const section = input.full ? report.trim() : sectionText(carnet, agent, report, input.section);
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
