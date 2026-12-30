import { vi } from 'vite-plus/test';
import { calmSystem } from '../../server/tests/calm-machine.ts';

vi.mock('@rucher/system', async (original) => calmSystem(await original()));
