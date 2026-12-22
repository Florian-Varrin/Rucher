import type { MethodResult, SessionAge, SessionSummary } from '@rucher/protocol';

export const MIN_QUERY = 2;

export interface FoundSession {
  id: string;
  workspace: string;
  name: string;
  age: SessionAge;
  snippet: string;
  resumable: boolean;
}

export function foundSession(summary: SessionSummary, snippet = ''): FoundSession {
  return {
    id: summary.id,
    workspace: summary.workspace ?? '',
    name: summary.name ?? summary.id.slice(0, 8),
    age: summary.age,
    snippet,
    resumable: summary.can.resume,
  };
}

export function foundSessions(result: MethodResult<'find'>): FoundSession[] {
  return result.sessions.map((item) => foundSession(item.session, item.hits[0]?.snippet ?? ''));
}
