import { expect, test } from 'vite-plus/test';
import {
  ChatHistoryParamsSchema,
  ChatTextMessageEventSchema,
  ChatSendParamsSchema,
  DiscussionProposalSchema,
  ThreadSchema,
} from '../src/index.ts';

test('a message goes to a thread by its id, and its history is asked by thread or by agent', () => {
  expect(
    ChatSendParamsSchema.safeParse({ session: 's1', target: { to: 'thread', id: 3 }, text: 'x' })
      .success,
  ).toBe(true);
  expect(ChatHistoryParamsSchema.safeParse({ session: 's1', thread: 3 }).success).toBe(true);
  expect(ChatHistoryParamsSchema.safeParse({ session: 's1', agent: 'a', thread: 3 }).success).toBe(
    false,
  );
});

test('a chat entry of a thread carries its id', () => {
  const entry = { session: 's1', agent: 'a', messageId: 'm', role: 'assistant', text: 'x' };
  expect(ChatTextMessageEventSchema.parse({ ...entry, thread: 3 }).thread).toBe(3);
  expect(ChatTextMessageEventSchema.parse(entry).thread).toBeUndefined();
});

test('a proposal is an answer, or a decision with its reason', () => {
  expect(DiscussionProposalSchema.safeParse({ answer: 'ioredis' }).success).toBe(true);
  expect(DiscussionProposalSchema.safeParse({ decision: 'ignored', reason: 'fine' }).success).toBe(
    true,
  );
  expect(DiscussionProposalSchema.safeParse({ decision: 'discuss' }).success).toBe(false);
  expect(DiscussionProposalSchema.safeParse({}).success).toBe(false);
  const thread = {
    id: 1,
    agent: 'a',
    item: 'finding',
    n: 1,
    total: 2,
    openedAt: '2026-12-21T00:00:00.000Z',
    proposal: null,
  };
  expect(ThreadSchema.safeParse(thread).success).toBe(true);
  expect(ThreadSchema.safeParse({ ...thread, proposal: undefined }).success).toBe(false);
});
