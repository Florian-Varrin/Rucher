// The wording of the line one reply of the supervisor leaves.

const CHOICE_LIMIT = 80;

export const SESSION_TARGET = 'session';
export const RESUMING = 'resuming';
export const WITH_THE_OTHERS = 'goes with the others';
export const IN_THREAD = 'in its thread';

export function shortChoice(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > CHOICE_LIMIT ? `${line.slice(0, CHOICE_LIMIT - 1)}…` : line;
}

export function replyText(choice: string, to: string | null, effect?: string): string {
  const head = to === null ? shortChoice(choice) : `${shortChoice(choice)} → ${to}`;
  return effect ? `${head} · ${effect}` : head;
}

export function applyingText(choice: string, agent: string): string {
  return `${choice} → ${SESSION_TARGET} is applying ${agent}`;
}

export function committingText(choice: string, agent: string): string {
  return `${choice} → ${SESSION_TARGET} is committing ${agent}`;
}

export function answerEffect(open: number): string {
  return open > 0 ? `${open} question${open === 1 ? '' : 's'} left` : 'all answered';
}

export function proposalText(id: number, name: string, text: string): string {
  return `About launch proposal ${id} (${name}): ${text}`;
}

export function proposalLabel(id: number): string {
  return `About launch proposal ${id}`;
}
