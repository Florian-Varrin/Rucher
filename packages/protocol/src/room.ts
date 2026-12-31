import * as z from 'zod/v4';

// The points of the machine as its server shares them out, all sessions together.
const points = z.number().int().nonnegative();

// By what a use of the machine takes the most points of.
const UsedMostSchema = z.enum(['cpu', 'memory']);

// Why the total is under the limit; both may hold.
export const RoomLoweredSchema = z.object({
  heat: z.boolean().optional(),
  // Programs outside Rucher.
  others: UsedMostSchema.optional(),
});
export type RoomLowered = z.infer<typeof RoomLoweredSchema>;

// Why an agent's points last changed: more use of one of the two, less use of both, a heavy command
// that holds its own, or those it held when the machine paused it.
export const POINTS_CAUSES = [...UsedMostSchema.options, 'calm', 'command', 'paused'] as const;
export type PointsCause = (typeof POINTS_CAUSES)[number];

export const RoomAgentSchema = z.object({
  // The agent's id.
  id: z.number().int().positive(),
  now: points,
  start: points,
  // Absent until they change.
  why: z.enum(POINTS_CAUSES).optional(),
  text: z.string(),
});
export type RoomAgent = z.infer<typeof RoomAgentSchema>;

export const RoomWaitSchema = z.object({
  // The agent's id; a paused one waits too.
  id: z.number().int().positive(),
  // What it needs to start.
  points,
  // Why it waits now; absent when it only waits for its turn to start.
  reason: z.string().optional(),
  text: z.string(),
});
export type RoomWait = z.infer<typeof RoomWaitSchema>;

export const RoomCommandSchema = z.object({
  id: z.string().min(1),
  session: z.object({ id: z.string().min(1), name: z.string().nullable() }),
  // Null for the session's own. An agent stopped since may still have one that runs.
  agent: z.object({ id: z.number().int().positive(), name: z.string() }).nullable(),
  // Set on an `apply.check`: of its agent's work, or of all that a commit takes.
  check: z.enum(['apply', 'commit']).optional(),
  command: z.string(),
  points,
  state: z.enum(['waiting', 'running']),
  // When it asked while it waits, when it started once it runs.
  since: z.iso.datetime(),
  // Why it waits now.
  reason: z.string().optional(),
  // Set while it may be started without room: what to confirm first.
  forceStart: z.object({ question: z.string() }).optional(),
  // Whose it is, its points and its state, without how long.
  text: z.string(),
});
export type RoomCommand = z.infer<typeof RoomCommandSchema>;

export const RoomViewSchema = z.object({
  // Held by the agents and the commands that run; may be over the total.
  used: points,
  // What is offered now, never over the limit.
  total: points,
  limit: points,
  // Absent while the total is at the limit.
  lowered: RoomLoweredSchema.optional(),
  text: z.string(),
  // Those that hold points.
  agents: z.array(RoomAgentSchema),
  // Those without room, in the order they start.
  waits: z.array(RoomWaitSchema),
  // The heavy commands, in the order they asked.
  commands: z.array(RoomCommandSchema),
});
export type RoomView = z.infer<typeof RoomViewSchema>;

export const RoomChangedEventSchema = z.object({ room: RoomViewSchema });
