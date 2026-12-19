import type { Finding } from '@rucher/carnet';
import { ENVIRONMENT_RULE } from './texts.ts';

// What the server sends an agent it runs, where an interactive main would send it a message.

const article = (kind: string) => (/^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`);

export interface AgentLaunchInput {
  name: string;
  kind: string;
  task: string | null;
  reportPath: string;
  rules: string;
}

/** A fork's first message: it already holds the conversation, so its brief stays a tool call away. */
export function forkLaunchMessage(input: AgentLaunchInput): string {
  return [
    `You are agent \`${input.name}\`, ${article(input.kind)} agent of this session.`,
    ...(input.task ? [`Task: ${input.task}`] : []),
    'Your contract and brief: `agent_brief` with your name. Read it before anything else.',
    `Your report: ${input.reportPath}`,
    '',
    input.rules,
  ].join('\n');
}

/** A cold agent's first message: its brief, so it starts without a round trip. */
export function coldLaunchMessage(input: Omit<AgentLaunchInput, 'rules'>, brief: string): string {
  return [
    `You are agent \`${input.name}\`, ${article(input.kind)} agent.`,
    `Your report: ${input.reportPath}`,
    '',
    brief,
  ].join('\n');
}

/** The system prompt addition of an agent the server starts cold. */
export function coldSystemAppend(input: {
  kind: string;
  contract: string | undefined;
  rules: string;
}): string {
  const contract = input.contract ? [`Your contract (${input.kind}):`, input.contract, ''] : [];
  return [...contract, ENVIRONMENT_RULE, '', input.rules].join('\n');
}

export const ENVIRONMENT_FIXED_MESSAGE =
  'The environment is fixed: go on where you stopped, then end with `agent_done` again.';

export const GO_ON_MESSAGE = 'Go on with your task, then end with `agent_done` again.';

export const REVIEW_AGAIN_MESSAGE =
  'Your findings were sent back and the target has finished again: review what changed since your findings, then end with `agent_done` again.';

export function promotedMessage(kind: string): string {
  return `You are now ${article(kind)} agent: read your contract with \`agent_brief\`.`;
}

export function findingsSentMessage(review: string, findings: readonly Finding[]): string {
  const lines = findings.flatMap((finding) => {
    const location = finding.location ? ` ${finding.location}` : '';
    const entry = [`${finding.n}. [${finding.severity}]${location}: ${finding.text}`];
    if (finding.fix) entry.push(`   Proposed fix: ${finding.fix}`);
    return entry;
  });
  return [
    `The human sends you findings of ${review} to fix:`,
    ...lines,
    '',
    'Fix them, then end with `agent_done` again.',
  ].join('\n');
}

/** A tool's write went through, but the server could not move the agent. */
export function runtimeFailure(message: string): string {
  return `Saved, but the server could not run the agent: ${message}. Tell the human; Modify retries.`;
}
