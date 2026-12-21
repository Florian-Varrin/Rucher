import { parseThen, type ReportSummaryData } from '@rucher/protocol';

// The options of /rucher:next on a finished agent (docs/actions), as buttons: what the main would
// ask with AskUserQuestion, each carried out by its protocol method.

export type NextType =
  | 'answer'
  | 'triage'
  | 'resume'
  | 'apply'
  | 'commit'
  | 'inject'
  | 'summarize'
  | 'promote'
  | 'spawn'
  | 'send-back'
  | 'close'
  | 'later';

export interface NextOption {
  type: NextType;
  label: string;
  recommended: boolean;
  // promote, spawn: the kind it continues as or starts.
  kind?: string;
  // spawn: the workflow run whose next step it takes.
  workflowRun?: number;
  // send-back: the agent the work goes back to.
  target?: string;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function option(type: NextType, label: string, extra: Partial<NextOption> = {}): NextOption {
  return { type, label, recommended: false, ...extra };
}

function thenOptions(summary: ReportSummaryData, text: string): NextOption[] {
  const step = parseThen(text);
  switch (step?.primitive) {
    case 'inject':
      return [option('inject', 'Inject'), option('summarize', 'Inject and summarize')];
    case 'promote':
      return [option('promote', `${capitalized(step.kind!)} next`, { kind: step.kind! })];
    case 'spawn': {
      const run = summary.step;
      const workflowRun = run?.current && run.transition === text ? run.run.id : undefined;
      return [
        option('spawn', `Spawn ${step.kind!}`, {
          kind: step.kind!,
          ...(workflowRun ? { workflowRun } : {}),
        }),
      ];
    }
    case 'resume source': {
      const target = summary.agent.target;
      return target ? [option('send-back', `Send back to ${target}`, { target })] : [];
    }
    case 'apply':
      return [option('apply', 'Apply')];
    case 'none':
      return [option('close', 'Close')];
    default:
      // waves come with the server's step 6.
      return [];
  }
}

function recommendFirst(options: NextOption[]): NextOption[] {
  return options.map((item, index) => ({ ...item, recommended: index === 0 }));
}

export function nextOptions(summary: ReportSummaryData): NextOption[] {
  const { agent } = summary;
  if (agent.status === 'blocked') {
    return recommendFirst([option('resume', 'Resume'), option('close', 'Close'), later()]);
  }
  if (agent.status === 'test') {
    return recommendFirst([option('commit', 'Commit'), option('later', 'Not yet')]);
  }
  if (agent.awaiting) {
    return recommendFirst([option('later', `Waiting on ${agent.awaiting}`)]);
  }
  const lead: NextOption[] = [];
  if ((summary.questions?.open ?? 0) > 0) lead.push(option('answer', 'Answer the questions'));
  else if ((agent.detail.findings?.pending ?? 0) > 0) {
    return recommendFirst([option('triage', 'Triage the findings'), later()]);
  }
  const steps = (summary.then ?? []).flatMap((text) => thenOptions(summary, text));
  if (agent.status === 'apply' && !steps.some((item) => item.type === 'apply')) {
    steps.unshift(option('apply', 'Apply'));
  }
  const options = [...lead, ...steps];
  if (!options.some((item) => item.type === 'close')) options.push(option('close', 'Close'));
  return recommendFirst([...options, later()]);
}

// The launch proposal's preset: the step's kind picked, the run kept, the worktree when it has one.
export function spawnPreset(
  option: NextOption,
  agent: { name: string; sandbox: string | null },
): {
  pick: string;
  workflowRun: number | null;
  target: string | null;
  task: string;
  spawn: true;
} {
  return {
    pick: option.kind!,
    workflowRun: option.workflowRun ?? null,
    target: agent.sandbox ? agent.name : null,
    task: '',
    spawn: true,
  };
}

function later(): NextOption {
  return option('later', 'Later');
}

// Until the server applies (step 5), the main applies and commits as in interactive mode.
export function applyMessage(agent: string): string {
  return `Apply ${agent}.`;
}

export function commitMessage(agent: string): string {
  return `${agent} is tested: commit it.`;
}

export function summarizeMessage(agent: string, part: string): string {
  return `Summarize what ${agent} handed in (${part}), just injected, in at most 10 lines: the answer or findings, the ranked options with their trade-offs, and the decision now mine, with a recommendation.`;
}

export const RESUME_MESSAGE = 'The environment is fixed: go on where you stopped.';

export function injectedLine(agent: string, lineCount: number): string {
  return `${agent} injected (${lineCount} line${lineCount === 1 ? '' : 's'}).`;
}

export const INJECTED_NOTE = 'injected';
