import { buildBrief, type Brief } from '../brief.ts';
import type { Carnet } from '../carnet.ts';
import type { Ctx } from '@rucher/carnet';
import { hasAgentEvent } from '@rucher/carnet';
import { memoryMaxCharacters } from '../memory.ts';
import { memoryHalfLife } from '@rucher/carnet';

export interface BriefResult extends Brief {
  // The first read: the brief was received and logged.
  received: boolean;
}

export function receiveBrief(carnet: Carnet, ctx: Ctx, session: string, name: string): BriefResult {
  const agent = carnet.agents.require(session, name);
  const brief = buildBrief(ctx, agent.id, {
    maxCharacters: memoryMaxCharacters(carnet.env.RUCHER_MEMORY_MAX_CHARACTERS),
    halfLifeDays: memoryHalfLife(carnet.env.RUCHER_MEMORY_HALF_LIFE_DAYS),
  });
  const received = !hasAgentEvent(ctx, agent.id, 'briefed');
  if (received) {
    carnet.events.log(session, {
      type: 'briefed',
      agent: agent.name,
      agentId: agent.id,
      note: `${brief.parts.length} part${brief.parts.length === 1 ? '' : 's'}`,
      payload: {
        parts: brief.parts.map((part) => ({
          type: part.type,
          chars: part.text?.length ?? 0,
          bytes: part.bytes ?? null,
          missing: part.missing ?? false,
        })),
      },
    });
  }
  return { ...brief, received };
}
