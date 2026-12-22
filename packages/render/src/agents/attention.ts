import type { AttentionReason } from '@rucher/protocol';

export interface AttentionNotice {
  title: string;
  body: string;
}

const TITLES: Record<AttentionReason, string> = {
  waiting: 'Waiting on supervisor',
  recalled: 'Back on supervisor',
  permission: 'Permission requested',
  question: 'Question asked',
};

/** The words of a notification: what the supervisor is called to, and on what. */
export function attentionNotice(reason: AttentionReason, subject: string): AttentionNotice {
  return { title: TITLES[reason], body: subject };
}
