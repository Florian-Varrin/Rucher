import type { AgentMode, MethodResult, NextOptionData, ReportSummaryData } from '@rucher/protocol';
import type { Desk } from '../desk/store.ts';

export interface NextExtras {
  // A send-back's or a modification's words: what the supervisor typed.
  text?: string;
  // A promotion's start.
  mode?: AgentMode | null;
  mission?: string;
  repo?: string;
}

// The calls of the report card: the agent's report with its options, and the option picked.
export function createReport(desk: Pick<Desk, 'request' | 'refresh'>) {
  return {
    async load(session: string, agent: string | null): Promise<ReportSummaryData | null> {
      const { summary } = await desk.request('agent.report', {
        session,
        ...(agent ? { agent } : {}),
      });
      return summary;
    },
    // The state is read again before the answer is used: it may name what the option just made.
    async next(
      session: string,
      agent: string,
      option: NextOptionData,
      extras: NextExtras = {},
    ): Promise<MethodResult<'agent.next'>> {
      const { mode, mission, repo, text } = extras;
      const result = await desk.request('agent.next', {
        session,
        agent,
        option: {
          ...option,
          ...(mode ? { mode } : {}),
          ...(mission?.trim() ? { mission: mission.trim() } : {}),
          ...(repo ? { repo } : {}),
        },
        ...(text?.trim() ? { text: text.trim() } : {}),
      });
      await desk.refresh();
      return result;
    },
    // The line that says it was sent.
    async modify(session: string, agent: string, text: string): Promise<string> {
      await desk.request('agent.modify', { session, agent, text });
      return `${agent} revises its work.`;
    },
    async promotion(
      session: string,
      kind: string,
    ): Promise<Pick<MethodResult<'launch.suggest'>, 'repos' | 'forkUnavailable'>> {
      const { repos, forkUnavailable } = await desk.request('launch.suggest', { session, kind });
      return { repos, forkUnavailable };
    },
  };
}

export type Report = ReturnType<typeof createReport>;
