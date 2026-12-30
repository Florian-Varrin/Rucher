import type { AttentionReason } from '@rucher/protocol';

export interface AttentionNotice {
  title: string;
  body: string;
}

const TITLES: Record<AttentionReason, string> = {
  waiting: 'Waiting on you',
  recalled: 'Back on you',
  permission: 'Permission requested',
  question: 'Question asked',
};

/** The words of a notification: what the supervisor is called to, and on what. */
export function attentionNotice(reason: AttentionReason, subject: string): AttentionNotice {
  return { title: TITLES[reason], body: subject };
}

export const turnFailedNotice = (session: string): AttentionNotice => ({
  title: 'Turn failed',
  body: session,
});

export const jobDoneNotice = (job: number, title: string): AttentionNotice => ({
  title: 'Job done',
  body: `job ${job} "${title}"`,
});
