// What waits for an answer.
import {
  cold,
  story,
  open,
  call,
  start,
  item,
  QUESTION,
  FINDING,
  PLAN,
  changed,
} from './mirror-stories.ts';

story('items', 'questions, findings, discussions and what waits', {}, async (h, step) => {
  await open(h);
  for (const name of ['ask', 'tell', 'talk', 'pick']) {
    await start(h, name, 'plan');
    await h.handIn(name, { questions: [QUESTION] }, PLAN);
  }
  await h.check('questions asked');
  await step('questions.answer', () =>
    call(h, 'questions.answer', { agent: 'ask', answers: [{ n: 1, answer: 'Redis' }] }),
  );
  await step('agent_answer', () =>
    h.tool('agent_answer', { name: 'tell', answers: [{ n: 1, answer: 'Redis' }] }),
  );
  const thread = (await step('discussion.open', () =>
    call(h, 'discussion.open', { agent: 'talk', item: 'question', n: 1 }),
  )) as { thread: { id: number } };
  await step('discussion_propose', () =>
    h.tool(
      'discussion_propose',
      { name: 'talk', item: 'question', n: 1, answer: 'Memory' },
      'talk',
    ),
  );
  await step('discussion.settle', () =>
    call(h, 'discussion.settle', {
      thread: thread.thread.id,
      settle: 'accept',
    }),
  );
  await step('pending.reply', async () => {
    const waiting = await item(h, (one) => one.agent === 'pick');
    await call(h, 'pending.reply', { item: waiting.id, option: waiting.options[0]!.id });
  });
  await changed(h, 'built', 2);
  for (const name of ['read', 'judge']) {
    await call(h, 'agent.create', { ...cold(name, 'review'), target: 'built' });
    await h.handIn(name, { findings: [FINDING] });
  }
  await h.check('findings handed in');
  const decisions = [{ n: 1, decision: 'ignored', reason: 'kept' }];
  await step('findings.decide', () => call(h, 'findings.decide', { agent: 'read', decisions }));
  await step('review_decide', () => h.tool('review_decide', { name: 'judge', decisions }));
});
