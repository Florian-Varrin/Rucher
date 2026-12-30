import { expect, test } from 'vite-plus/test';
import { withoutSessionEnv } from '../src/index.ts';

test("a launcher's session variables never reach the sessions a process starts", () => {
  expect(
    withoutSessionEnv({
      PATH: '/bin',
      RUCHER_HOME: '/home',
      RUCHER_SESSION_ID: 's',
      RUCHER_WS: 'shop',
      RUCHER_VERSION: '1.0.0',
      CLAUDECODE: '1',
      CLAUDE_PID: '42',
      CLAUDE_CODE_SESSION_ID: 'c',
      EMPTY: undefined,
    }),
  ).toEqual({ PATH: '/bin', RUCHER_HOME: '/home' });
});
