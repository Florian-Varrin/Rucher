import { vi } from 'vite-plus/test';
import { calmSystem } from './calm-machine.ts';

vi.mock('@rucher/system', async (original) => calmSystem(await original()));
