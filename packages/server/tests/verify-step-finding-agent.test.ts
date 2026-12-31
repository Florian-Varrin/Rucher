import { expect, test } from 'vite-plus/test';
import { soon, decide, items, drop, mender, work, fixing } from './verify-step-fixture.ts';

test.each(work)('its own fixes $state, an agent is taken for a finding: $in', async (row) => {
  const s = await fixing('implement');
  await decide(s, 'spawned', { agent: 'mender', kind: 'implement' });
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await row.put(s);
  // Applied first, which launched the agent, even when what it holds now is not in.
  const launched = row.in || ['taken back', 'applied, then changed again'].includes(row.state);
  if (launched) {
    await s.atWork('mender');
    await drop(s, 'mender');
  }
  if (row.in) await expect.poll(async () => (await items(s)).length, soon).toBe(1);
  const reply = await s.call('agent_create', mender, 'main');
  if (row.in) await s.atWork('mender');
  else {
    expect(reply).toContain('Apply the changes of check first');
    expect(s.agent('mender')?.status).toBe(launched ? 'closed' : undefined);
  }
});
