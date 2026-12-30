import { vi } from 'vite-plus/test';
import { calmSystem } from './calm-machine.ts';

vi.mock('@rucher/system', async (original) => calmSystem(await original()));

// Counted in real seconds, a slow test would be overtaken by it: one that wants a wake sets its delay.
vi.mock('../src/session-wakes.ts', async (original) => ({
  ...(await original<typeof import('../src/session-wakes.ts')>()),
  WAKE_DELAY_MS: 600_000,
}));
