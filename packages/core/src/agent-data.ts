import type {
  AnswerResultData,
  DecideResultData,
  FindingsListData,
  ReportSummaryData,
  RunStepData,
} from '@rucher/protocol';
import type { RunStep } from '@rucher/render';
import type { AnswerResult } from './actions/agents.ts';
import { type FixOutcome, NO_FIXES } from './actions/fixes.ts';
import type { DecideResult } from './actions/findings.ts';
import type { Carnet } from './carnet.ts';
import { findingRows } from './finding-routes.ts';
import { questionOptions } from './question-options.ts';
import {
  type EnrichedReportSummary,
  findingsView,
  nextAgent,
  questionsView,
  reportDocument,
  summarizeReport,
} from './kinds.ts';

// The data the protocol's methods return, from the same gathers and actions as the tools' texts.

export function runStepData(step: RunStep): RunStepData {
  const { run } = step;
  return {
    run: {
      id: run.id,
      ...(run.chain ? { job: true } : {}),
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
    ...(step.loop
      ? {
          loop: {
            back: step.loop.back,
            rounds: step.loop.rounds,
            used: step.loop.used,
            ...(step.loop.exhausted ? { exhausted: step.loop.exhausted } : {}),
          },
        }
      : {}),
    ...(step.backTo ? { backTo: step.backTo.name } : {}),
  };
}

export function reportSummaryData(summary: EnrichedReportSummary): ReportSummaryData {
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
  if (!found) return null;
  const data = reportSummaryData(summarizeReport(carnet, session, found));
  // A client reads the whole of it; the summary alone is what a model gets.
  const document = reportDocument(carnet, session, found).text;
  if (data.plan) data.plan = { ...data.plan, document };
  return { ...data, document };
}

export function questionsData(carnet: Carnet, session: string, name: string, all = false) {
  const { questions, discussing } = questionsView(carnet, session, name, all);
  return {
    questions: questions.map((question) => ({ ...question, options: questionOptions(question) })),
    discussing,
  };
}

export function findingsData(
  carnet: Carnet,
  session: string,
  name: string,
  all = false,
): FindingsListData {
  const view = findingsView(carnet, session, name);
  return {
    findings: findingRows(all ? view.all : view.open, view.all, view),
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

export function decideResultData(
  carnet: Carnet,
  result: DecideResult,
  fixes: Pick<FixOutcome, 'launched' | 'proposals' | 'planned' | 'inMain'> = NO_FIXES,
): DecideResultData {
  const { step, ...rest } = result;
  const view = findingsView(carnet, result.agent.session, result.agent.name);
  return {
    ...rest,
    findings: findingRows(result.findings, view.all, view),
    launched: fixes.launched,
    proposals: fixes.proposals,
    planned: fixes.planned,
    askedMain: fixes.inMain !== undefined,
    agent: carnet.status.agent(result.agent),
    discussing: result.discussing.map((discussion) => discussion.n),
    sent: result.sent.map((finding) => finding.n),
    ...(step ? { step: runStepData(step) } : {}),
  };
}
