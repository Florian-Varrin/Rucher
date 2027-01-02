import type { Client, MachineUseResult, Use } from '@rucher/protocol';
import { reactive } from 'vue';

export const USE_EVERY_MS = 5000;

export type Machine = ReturnType<typeof createMachine>;

/** Whether the details of the room are open, and the real use read while they are. */
export function createMachine() {
  const state = reactive({
    open: false,
    // Absent until read, and once it cannot be.
    use: undefined as MachineUseResult | undefined,
    // The last read was refused.
    failed: false,
  });
  let client: Client | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  // The read under way; another one makes its answer stale.
  let asking: object | undefined;

  async function ask(): Promise<void> {
    if (!client || asking) return;
    const mine = (asking = {});
    let use: MachineUseResult | undefined;
    let failed = false;
    try {
      use = await client.request('machine.use', {});
    } catch {
      failed = true;
    }
    if (asking !== mine) return;
    asking = undefined;
    state.use = use;
    state.failed = failed;
  }

  function show(): void {
    if (state.open) return;
    state.open = true;
    timer = setInterval(() => void ask(), USE_EVERY_MS);
    void ask();
  }

  function hide(): void {
    state.open = false;
    state.use = undefined;
    state.failed = false;
    asking = undefined;
    clearInterval(timer);
  }

  return {
    state,
    attach(next: Client): void {
      client = next;
      asking = undefined;
      state.failed = false;
      if (state.open) void ask();
    },
    show,
    hide,
    toggle: () => (state.open ? hide() : show()),
  };
}

const GIB = 1024 ** 3;

const amount = (value: number): string =>
  String(value < 10 ? Math.round(value * 10) / 10 : Math.round(value));

const threads = (value: number) => `${amount(value)} ${value === 1 ? 'thread' : 'threads'}`;
const gibibytes = (bytes: number) => `${amount(bytes / GIB)} GiB`;

export interface UseLine {
  label: string;
  text: string;
  // Absent where other programs are not measured.
  split?: string;
  // The parts of the bar, as weights of the whole.
  rucher: number;
  others: number;
  rest: number;
}

function useLine(
  label: string,
  use: Use,
  said: (value: number) => string,
  figure = amount,
): UseLine {
  const { total, used, rucher, others } = use;
  const apart = rucher !== undefined && others !== undefined;
  const mine = apart ? rucher : (used ?? 0);
  const theirs = apart ? others : 0;
  return {
    label,
    text: used === undefined ? 'not measured' : `${figure(used)} of ${said(total)}`,
    ...(apart ? { split: `Rucher ${said(rucher)} · other programs ${said(others)}` } : {}),
    rucher: mine,
    others: theirs,
    rest: Math.max(0, total - mine - theirs),
  };
}

export function useLines({ processors, memory }: MachineUseResult): UseLine[] {
  return [
    ...(processors ? [useLine('Processor', processors, threads)] : []),
    ...(memory ? [useLine('Memory', memory, gibibytes, (bytes) => amount(bytes / GIB))] : []),
  ];
}

export function holderUse(
  use: { processors?: number | undefined; memory?: number | undefined } | undefined,
): string {
  const parts = [
    use?.processors === undefined ? undefined : threads(use.processors),
    use?.memory === undefined ? undefined : gibibytes(use.memory),
  ].filter(Boolean);
  return parts.length > 0 ? `uses ${parts.join(' · ')}` : 'use not measured';
}
