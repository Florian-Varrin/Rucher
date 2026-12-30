import type { Finding } from './findings.ts';

/** How often a verify of a plan sends work back before whoever leads the job takes over. */
export const VERIFY_ROUNDS = 2;

const SEND_BACK_TO = 'send back ';

export const sendBackRoute = (step: string) => `${SEND_BACK_TO}${step}`;

/** The step or agent a finding's route names. */
export function sentBackName(route: string | null | undefined): string | undefined {
  return route?.startsWith(SEND_BACK_TO) ? route.slice(SEND_BACK_TO.length).trim() : undefined;
}

/**
 * The findings that keep a verify from passing, by number: each has to be fixed, set aside, or sent
 * back and checked again.
 */
export function verifyHolding(findings: readonly Finding[], doneAt: string | null): number[] {
  return findings.flatMap(({ n, decision, deliveredAt }) => {
    if (decision === 'fixed' || decision === 'ignored') return [];
    const checked = decision === 'sent' && deliveredAt !== null && deliveredAt < (doneAt ?? '');
    return checked ? [] : [n];
  });
}
