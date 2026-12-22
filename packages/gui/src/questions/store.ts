import type { MethodResult } from '@rucher/protocol';
import type { Desk } from '../desk/store.ts';

// The calls of the question card.
export function createQuestions(desk: Pick<Desk, 'request'>) {
  return {
    list(session: string, agent: string): Promise<MethodResult<'questions.list'>> {
      return desk.request('questions.list', { session, agent, all: true });
    },
    answer(
      session: string,
      agent: string,
      n: number,
      answer: string,
    ): Promise<MethodResult<'questions.answer'>> {
      return desk.request('questions.answer', { session, agent, answers: [{ n, answer }] });
    },
  };
}

export type Questions = ReturnType<typeof createQuestions>;
