import type {
  AnswerResultData,
  DecideResultData,
  FindingsListData,
  ReportSummaryData,
  RunStepData,
} from '@rucher/protocol';
import type { ReportSummary, RunStep } from '@rucher/render';
import type { AnswerResult } from './actions/agents.ts';
import type { DecideResult } from './actions/findings.ts';
import type { Carnet } from './carnet.ts';
import { findingsView, nextAgent, questionsView, summarizeReport } from './kinds.ts';

// The data the protocol's methods return, from the same gathers and actions as the tools' texts.

export function runStepData(step: RunStep): RunStepData {
  const { run } = step;
  return {
    run: {
      id: run.id,
      name: run.name,
      status: run.status,
      steps: run.workflow.steps.map((item) => ({
        kind: item.kind,
        ...(item.via ? { via: item.via } : {}),
      })),
    },
    index: step.index,
    current: step.current,
    ...(step.transition ? { transition: step.transition } : {}),
    ...(step.taken ? { taken: step.taken } : {}),
    ...(step.loop ? { loop: step.loop } : {}),
    ...(step.backTo ? { backTo: step.backTo.name } : {}),
  };
}

export function reportSummaryData(summary: ReportSummary): ReportSummaryData {
  const { step, ...rest } = summary;
  return { ...rest, ...(step ? { step: runStepData(step) } : {}) };
}

// The named agent's summary, else the first one waiting; null when none waits.
export function agentReportData(
  carnet: Carnet,
  session: string,
  name?: string,
): ReportSummaryData | null {
  const found = nextAgent(carnet, session, name);
  return found ? reportSummaryData(summarizeReport(carnet, session, found)) : null;
}

export function questionsData(carnet: Carnet, session: string, name: string, all = false) {
  const { questions, discussing } = questionsView(carnet, session, name, all);
  return { questions, discussing };
}

export function findingsData(
  carnet: Carnet,
  session: string,
  name: string,
  all = false,
): FindingsListData {
  const view = findingsView(carnet, session, name);
  return {
    findings: [...(all ? view.all : view.open)],
    discussing: [...view.discussed],
    routes: [...view.routes],
    inRun: view.inRun,
  };
}

export function answerResultData(carnet: Carnet, result: AnswerResult): AnswerResultData {
  return {
    ...result,
    agent: carnet.status.agent(result.agent),
    discussing: result.discussing.map((discussion) => discussion.n),
  };
}

export function decideResultData(carnet: Carnet, result: DecideResult): DecideResultData {
  const { step, ...rest } = result;
  return {
    ...rest,
    agent: carnet.status.agent(result.agent),
    discussing: result.discussing.map((discussion) => discussion.n),
    sent: result.sent.map((finding) => finding.n),
    ...(step ? { step: runStepData(step) } : {}),
  };
}
