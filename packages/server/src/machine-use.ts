import type { MachineUseResult, Use } from '@rucher/protocol';
import type { MachineMonitor, MachineUse, ProcessOwner } from '@rucher/system';
import type { RoomContents } from './room.ts';

const holding = (use: Partial<MachineUse> | undefined) => ({
  ...(use?.cpu === undefined ? {} : { processors: use.cpu }),
  ...(use?.memory === undefined ? {} : { memory: Math.round(use.memory) }),
});

const split = (total: number, used?: number, rucher?: number, others?: number): Use => ({
  total,
  ...(used === undefined ? {} : { used }),
  // Without the others measured, there is no split.
  ...(others === undefined || rucher === undefined ? {} : { rucher, others }),
});

const same = (one: ProcessOwner, other: ProcessOwner) =>
  one.session === other.session && one.agent === other.agent;

/** What is really in use now, all together and by each that holds room. */
export function machineUse(machine: MachineMonitor, room: RoomContents): MachineUseResult {
  const reading = machine.reading();
  // Unlisted, they only tell the use last read.
  const commands = reading?.unlisted ? [] : machine.commands();
  const agents = room.agents.map(({ id, session }) => ({
    id,
    ...holding(machine.useOf({ session, agent: id })),
  }));
  const running = room.commands
    .filter(({ state }) => state === 'running')
    .map(({ key, owner }) => {
      const found = commands.find((one) => key.endsWith(`/${one.mark}`) && same(one.owner, owner));
      return { id: key, ...holding(found?.partial ? undefined : found) };
    });
  if (!reading) return { agents, commands: running };
  const { processors, memory, cpu, rucher, others } = reading;
  return {
    processors: split(
      processors,
      cpu === undefined ? undefined : cpu * processors,
      rucher?.cpu,
      others?.cpu,
    ),
    memory: split(
      memory.total,
      Math.max(0, memory.total - memory.available),
      rucher?.memory,
      others?.memory,
    ),
    agents,
    commands: running,
  };
}
