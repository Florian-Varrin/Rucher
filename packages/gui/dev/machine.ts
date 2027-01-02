import { readFileSync, writeFileSync } from 'node:fs';
import type { startServer } from '@rucher/server';
import { createMachineMonitor } from '@rucher/system';

type Monitor = NonNullable<Parameters<typeof startServer>[0]['machine']>;
type Reading = NonNullable<ReturnType<Monitor['reading']>>;

// Threads kept busy, and GiB held.
interface Held {
  threads: number;
  memory: number;
}

export interface FakeMachine {
  processors: number;
  // GiB.
  memory: number;
  // Of its only sensor, whose critical point is 100 °C.
  temperature: number;
  // By every program outside Rucher.
  others: Held;
  // By each agent, and by each heavy command.
  agent: Held;
  command: Held;
}

export const CALM_MACHINE: FakeMachine = {
  processors: 16,
  memory: 32,
  temperature: 50,
  // Under a point of the room, so that nothing is held back.
  others: { threads: 0.5, memory: 1 },
  agent: { threads: 1.5, memory: 2 },
  command: { threads: 6, memory: 4 },
};

const GIB = 1024 ** 3;
const INTERVAL_MS = 1000;

/** A monitor of a made-up machine, read again every second from a JSON file to edit at will. */
export function fakeMachine(file: string): Monitor {
  try {
    writeFileSync(file, `${JSON.stringify(CALM_MACHINE, null, 2)}\n`, { flag: 'wx' });
  } catch (error) {
    // A prepared one is kept.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  let machine = CALM_MACHINE;
  let last: Reading | undefined;
  let timer: NodeJS.Timeout | undefined;
  const listeners = new Set<() => void>();
  // Those asked about since the last reading: the running ones.
  const agents = new Set<string>();
  // Only to tell which commands still run, by their mark.
  const processes = createMachineMonitor();

  const used = ({ threads, memory }: Held): { cpu: number; memory: number } => ({
    cpu: threads,
    memory: Math.round(memory * GIB),
  });

  function read(): void {
    try {
      machine = { ...CALM_MACHINE, ...(JSON.parse(readFileSync(file, 'utf8')) as object) };
    } catch {
      // Half written: the machine stays as it was.
    }
    const { processors, memory, temperature, others, agent } = machine;
    const running = processes.commands().length;
    const rucher = {
      threads: agent.threads * agents.size + machine.command.threads * running,
      memory: agent.memory * agents.size + machine.command.memory * running,
    };
    agents.clear();
    const busy = Math.min(processors, rucher.threads + others.threads);
    last = {
      at: Date.now(),
      cpu: busy / processors,
      processors,
      memory: {
        total: memory * GIB,
        available: Math.max(0, memory - rucher.memory - others.memory) * GIB,
      },
      sensors: [{ id: 'fake', name: 'fake board', temperature, critical: 100 }],
      others: used(others),
      rucher: used(rucher),
    };
  }

  async function sample(): Promise<void> {
    await processes.sample();
    read();
    for (const listener of listeners) listener();
  }

  read();

  return {
    start() {
      timer ??= setInterval(() => void sample(), INTERVAL_MS);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    sample,
    reading: () => last,
    heldFor: () => 0,
    // As hot as it is, it has been for long.
    aboveFor: (_, level) => (machine.temperature >= level ? 600_000 : 0),
    track: () => {},
    trackCommand: (owner, mark, pid) => processes.trackCommand(owner, mark, pid),
    usage: () => [],
    useOf({ session, agent }) {
      if (agent === undefined) return undefined;
      agents.add(`${session}/${agent}`);
      return used(machine.agent);
    },
    commands: () =>
      processes.commands().map((command) => ({ ...command, ...used(machine.command) })),
    onReading(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
