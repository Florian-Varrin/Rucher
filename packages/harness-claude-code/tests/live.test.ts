import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { RunnerEvent } from '@rucher/protocol';
import { claudeCodeHarness, findClaudeCode } from '../src/sdk/index.ts';

// Runs the user's own Claude Code with their login: kept out of CI.
test.skipIf(!process.env.RUCHER_LIVE_SDK)(
  'live: a main answers, keeps its session id, and resumes under it',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rucher-live-'));
    const harness = claudeCodeHarness({
      path: findClaudeCode(process.env).path,
      env: process.env,
      hooks: { preToolUse: () => undefined, sessionStart: () => undefined },
    });
    const sessionId = randomUUID();
    const opts = {
      cwd,
      dirs: [],
      model: 'haiku',
      sessionId,
      systemAppend: 'Answer in one word.',
      mcp: { url: 'http://127.0.0.1:9/mcp', token: 'none' },
      access: 'main' as const,
      roots: [cwd],
    };
    const reply = async (runner: ReturnType<typeof harness.start>, text: string) => {
      await runner.send({ text });
      const events: RunnerEvent[] = [];
      for await (const event of runner.events()) {
        events.push(event);
        if (event.type === 'turn-end') break;
      }
      return events;
    };
    const first = harness.start(opts);
    expect(await first.harnessRef).toBe(sessionId);
    const events = await reply(first, 'Reply with the single word pong.');
    const message = events.find((event) => event.type === 'message');
    expect(message && 'text' in message ? message.text.toLowerCase() : '').toContain('pong');
    await first.close();
    const resumed = harness.resume(sessionId, opts);
    expect(await resumed.harnessRef).toBe(sessionId);
    expect((await reply(resumed, 'Again.')).some((event) => event.type === 'turn-end')).toBe(true);
    await resumed.close();
  },
  180_000,
);
