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

const count = z.number().int().nonnegative();
const percent = count;

const SessionRefSchema = z.object({ id: z.string().min(1), name: z.string().nullable() });

// Set on what takes a big share.
export const RoomHeavySchema = z.object({
  word: z.enum(['heavy', 'very heavy']),
  reason: z.string().optional(),
});
export type RoomHeavy = z.infer<typeof RoomHeavySchema>;

// Of the computed limit of the machine; absent until it is read.
const told = { share: percent.optional(), heavy: RoomHeavySchema.optional() };

// Add up to 100, or to the limit when it is set above.
export const RoomSharesSchema = z.object({
  reserved: percent,
  free: percent,
  // Taken off the limit for now.
  heldBack: percent,
  keptFree: percent,
});
export type RoomShares = z.infer<typeof RoomSharesSchema>;

export const RoomGaugeSchema = z.object({
  text: z.string(),
  state: z.enum(['normal', 'tight', 'full']),
  // In percent, where its bar ends.
  end: percent,
});
export type RoomGauge = z.infer<typeof RoomGaugeSchema>;

export const RoomReducedSchema = z.object({ short: z.string(), text: z.string() });
export type RoomReduced = z.infer<typeof RoomReducedSchema>;

export const RoomAgentSchema = z.object({
  // The agent's id.
  id: z.number().int().positive(),
  name: z.string().optional(),
  session: SessionRefSchema.optional(),
  ...told,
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
  name: z.string().optional(),
  session: SessionRefSchema.optional(),
  ...told,
  // What it needs to start.
  points,
  // Why it waits now; absent when it only waits for its turn to start.
  reason: z.string().optional(),
  text: z.string(),
});
export type RoomWait = z.infer<typeof RoomWaitSchema>;

export const RoomCommandSchema = z.object({
  id: z.string().min(1),
  session: SessionRefSchema,
  ...told,
  // Null for the session's own. An agent stopped since may still have one that runs.
  agent: z.object({ id: z.number().int().positive(), name: z.string() }).nullable(),
  // Set on an `apply.check`: of its agent's work, or of all that a commit takes.
  check: z.enum(['apply', 'commit']).optional(),
  // Its agent, its check or the session, in words; absent on an older server.
  whose: z.string().optional(),
  command: z.string(),
  points,
  state: z.enum(['waiting', 'running']),
  // When it asked while it waits, when it started once it runs.
  since: z.iso.datetime(),
  // Why it waits now.
  reason: z.string().optional(),
  // The same in one sentence.
  wait: z.string().optional(),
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
  // The three are absent on an older server; `shares` and `gauge` also until the machine is read.
  shares: RoomSharesSchema.optional(),
  gauge: RoomGaugeSchema.optional(),
  // Set while the total is under the limit.
  reduced: RoomReducedSchema.optional(),
  // Those that hold points.
  agents: z.array(RoomAgentSchema),
  // Those without room, in the order they start.
  waits: z.array(RoomWaitSchema),
  // The heavy commands, in the order they asked.
  commands: z.array(RoomCommandSchema),
});
export type RoomView = z.infer<typeof RoomViewSchema>;

// What is not measured is absent.
const UseSchema = z.object({
  total: z.number().nonnegative(),
  used: z.number().nonnegative().optional(),
  // The two are absent where other programs are not measured.
  rucher: z.number().nonnegative().optional(),
  others: z.number().nonnegative().optional(),
});
export type Use = z.infer<typeof UseSchema>;

const HolderUseSchema = z.object({
  // Processor threads kept busy.
  processors: z.number().nonnegative().optional(),
  // Bytes.
  memory: count.optional(),
});

/** The real use of the machine now, by those that hold room and all together. */
export const MachineUseResultSchema = z.object({
  // Processor threads.
  processors: UseSchema.optional(),
  // Bytes.
  memory: UseSchema.optional(),
  agents: z.array(HolderUseSchema.extend({ id: z.number().int().positive() })),
  commands: z.array(HolderUseSchema.extend({ id: z.string().min(1) })),
});
export type MachineUseResult = z.infer<typeof MachineUseResultSchema>;

export const RoomChangedEventSchema = z.object({ room: RoomViewSchema });
