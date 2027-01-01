import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { setup } from './host.ts';

const KEYS = [
  'grok_0123456789abcdefLOGIN',
  'grok_expired_secret_key_xx',
  'grok_stored_secret_key_xx',
  'crsr_0123456789abcdefLOGIN',
  'crsr_expired_secret_key_xx',
  'crsr_stored_secret_key_xx',
  'someone@example.com',
];

function leak(seen: unknown, log: string): void {
  const text = `${JSON.stringify(seen)}\n${log}`;
  for (const secret of KEYS) expect(text).not.toContain(secret);
  expect(text).not.toContain('grok_');
  expect(text).not.toContain('crsr_');
}

describe('Grok Build sign-in', () => {
  test('is not signed in', async () => {
    const { harness, home } = setup({ status: 'logged-out' });
    const status = await harness.loginStatus();
    expect(status).toEqual({ state: 'out', variable: null, error: null });
    leak(status, readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('is signed in', async () => {
    const { harness, home } = setup({});
    const status = await harness.loginStatus();
    expect(status).toEqual({ state: 'in', variable: null, error: null });
    leak(status, readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('is expired', async () => {
    const { harness, home } = setup({ status: 'expired' });
    const status = await harness.loginStatus();
    expect(status).toEqual({ state: 'expired', variable: null, error: null });
    leak(status, readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('takes a key from the environment and names the variable', async () => {
    const { harness, home, calls } = setup(
      { status: 'logged-out' },
      { GROK_BUILD_API_KEY: 'secret' },
    );
    const status = await harness.loginStatus();
    expect(status).toEqual({ state: 'env', variable: 'GROK_BUILD_API_KEY', error: null });
    expect(await harness.login()).toEqual(status);
    expect(calls().map((one) => one.call)).not.toContain('login');
    leak(status, readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('waits, then signs in and offers the models', async () => {
    const { harness, home } = setup({ status: 'logged-out', login: 'hang' });
    await expect(harness.models()).rejects.toThrow(/not connected/);
    expect(await harness.login()).toEqual({ state: 'wait', variable: null, error: null });
    expect(await harness.loginStatus()).toMatchObject({ state: 'wait' });
    writeFileSync(join(home, 'script.json.done'), '');
    const signed = await harness.loginSettled();
    expect(signed).toEqual({ state: 'in', variable: null, error: null });
    expect((await harness.models()).map((model) => model.id)).toContain('grok-4.7');
    leak([signed, await harness.loginStatus()], readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('cancels a wait', async () => {
    const { harness, home } = setup({ status: 'logged-out', login: 'hang' });
    expect(await harness.login()).toMatchObject({ state: 'wait' });
    const cancelled = await harness.loginCancel();
    expect(cancelled).toEqual({ state: 'out', variable: null, error: null });
    leak(cancelled, readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('a failure stays a short sentence, with no key', async () => {
    const { harness, home } = setup({ status: 'logged-out', login: 'fail' });
    expect(await harness.login()).toMatchObject({ state: 'wait' });
    const failed = await harness.loginSettled();
    expect(failed).toEqual({ state: 'out', variable: null, error: 'Sign-in failed' });
    leak(failed, readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('two concurrent logins start one worker', async () => {
    const { harness, home, calls } = setup({ status: 'logged-out', login: 'hang' });
    const [first, second] = await Promise.all([harness.login(), harness.login()]);
    expect(first).toEqual({ state: 'wait', variable: null, error: null });
    expect(second).toEqual(first);
    const cancelled = await harness.loginCancel();
    expect(cancelled).toEqual({ state: 'out', variable: null, error: null });
    expect(calls().filter((one) => one.call === 'login')).toHaveLength(1);
    leak([first, second, cancelled], readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('a cancel during start stops the login', async () => {
    const { harness, home } = setup({ status: 'logged-out', login: 'hang' });
    const started = harness.login();
    const cancelled = await harness.loginCancel();
    expect(cancelled.state).not.toBe('wait');
    await started;
    expect(await harness.loginStatus()).toMatchObject({ state: 'out' });
    leak([cancelled, await started], readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });

  test('stops when no browser can open', async () => {
    const { harness, home } = setup(
      { status: 'logged-out', login: 'hang' },
      { NO_OPEN_BROWSER: '1' },
    );
    expect(await harness.login()).toMatchObject({ state: 'wait' });
    const failed = await harness.loginSettled();
    expect(failed).toEqual({
      state: 'out',
      variable: null,
      error: 'No browser could be opened',
    });
    leak(failed, readFileSync(join(home, 'log.jsonl'), 'utf8'));
  });
});
