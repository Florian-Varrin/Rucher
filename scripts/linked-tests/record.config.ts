import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { UserConfig } from 'vite-plus';

// The config of the package under test, with the recorder first so it sees every later module.
const own = pathToFileURL(join(process.cwd(), 'vite.config.ts')).href;
const base = ((await import(own)) as { default: UserConfig }).default;
const setup = [base.test?.setupFiles ?? []].flat();

export default {
  ...base,
  test: { ...base.test, setupFiles: [join(import.meta.dirname, 'record-setup.ts'), ...setup] },
} satisfies UserConfig;
