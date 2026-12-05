import * as z from 'zod/v4';
import type { SessionOrigin } from './model/reserved.ts';

export const ACTORS = ['human', 'decider', 'supervisor'] as const;
export const ActorSchema = z.enum(ACTORS);
export type Actor = z.infer<typeof ActorSchema>;

export const ClientInfoSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1).optional(),
});
export type ClientInfo = z.infer<typeof ClientInfoSchema>;

// Set by the server, never sent on the wire: connected clients are always `human`, the decider
// and the autonomous supervisor dispatch in-process, so no client can claim another seat.
export interface CommandContext {
  actor: Actor;
  client: ClientInfo;
  origin?: SessionOrigin;
}
