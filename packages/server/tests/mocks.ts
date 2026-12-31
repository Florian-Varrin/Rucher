import { vi } from 'vite-plus/test';
import { calmSystem } from './calm-machine.ts';

vi.mock('@rucher/system', async (original) => calmSystem(await original()));

// Running every migration costs more than most tests do.
vi.mock('@rucher/core', async (original) => {
  const core = await original<typeof import('@rucher/core')>();
  const { seedDatabase } = await import('../../core/tests/migrated-database.ts');
  const openCarnetStore: typeof core.openCarnetStore = (options) => {
    seedDatabase(options.env);
    return core.openCarnetStore(options);
  };
  return { ...core, openCarnetStore };
});

// Counted in real seconds, a slow test would be overtaken by it: one that wants a wake sets its delay.
vi.mock('../src/session-wakes.ts', async (original) => ({
  ...(await original<typeof import('../src/session-wakes.ts')>()),
  WAKE_DELAY_MS: 600_000,
}));
