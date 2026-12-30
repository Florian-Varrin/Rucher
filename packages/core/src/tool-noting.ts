import type { ActionNote, AgentRuntime } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import type { ToolDefinition, ToolOutput } from './mcp/tools.ts';

export interface ToolNoting {
  // The call was refused: it has its line too, in the server's words.
  refused: (error: unknown) => never;
  // Before the effects, so the log of the agents does not tell the same start.
  ran: (out: ToolOutput) => void;
  // Once what is only known later is.
  settled: (out: ToolOutput) => Promise<void>;
  // Given to `applyEffects`, for a tool told from what each interrupt did.
  interrupted: ((agent: number, outcome: boolean | Error) => void) | undefined;
  failed: (reason: string) => void;
}

/** Writes the action lines of a tool's call, where a server can tell them. */
export function toolNoting(
  carnet: Carnet,
  runtime: AgentRuntime | undefined,
  tool: ToolDefinition,
  session: string,
  args: Record<string, unknown>,
  caller: number | undefined,
  call?: string,
): ToolNoting {
  const { gesture } = tool;
  const note = (told: {
    agents: ActionNote['agents'];
    reason?: string | undefined;
    failed?: boolean | undefined;
  }) => {
    if (!gesture) return undefined;
    const lead = caller === undefined ? undefined : carnet.agents.byId(caller);
    return runtime?.noted?.(session, {
      agents: told.agents,
      ...(told.reason === undefined ? {} : { reason: told.reason }),
      ...(told.failed ? { failed: true } : {}),
      action: gesture.action,
      ...(lead?.role === 'orchestrator'
        ? { by: 'orchestrator' as const, lead: lead.name }
        : { by: 'session' as const }),
      ...(call === undefined ? {} : { call }),
    });
  };
  let fail: ((reason: string) => void) | undefined;
  const interrupted = (id: number, outcome: boolean | Error) => {
    const name = carnet.agents.byId(id)?.name;
    // One of several left alone because it rests says nothing.
    if (!name || (outcome === false && args.name === undefined)) return;
    const reason =
      outcome instanceof Error ? outcome.message : outcome ? undefined : 'it is not running a turn';
    note({ agents: [name], reason, failed: reason !== undefined });
  };
  return {
    refused: (error) => {
      const agents = gesture?.asked(args);
      if (agents) note({ agents, reason: (error as Error).message, failed: true });
      throw error;
    },
    ran: (out) => {
      if (gesture?.perInterrupt) {
        if (!out.effects?.length && typeof args.name === 'string') {
          note({ agents: [args.name], reason: 'it is not running a turn', failed: true });
        }
        return;
      }
      const agents = out.acted ?? gesture?.asked(args) ?? [];
      if (agents.length) fail = note({ agents });
    },
    settled: async (out) => {
      for (const outcome of (await out.notes) ?? []) note(outcome);
    },
    interrupted: gesture?.perInterrupt ? interrupted : undefined,
    failed: (reason) => fail?.(reason),
  };
}
