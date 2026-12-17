import * as z from 'zod/v4';
import { ClientInfoSchema } from './actor.ts';
import { type Draft, draft, type FinalMethod, finalMethod } from './registry.ts';

const count = z.number().int().nonnegative();

export const ServerInfoSchema = z.object({
  name: z.literal('rucher'),
  version: z.string().min(1),
});

export const InitializeParamsSchema = z.object({
  protocolVersion: z.number().int().positive(),
  client: ClientInfoSchema,
});

export const InitializeResultSchema = z.object({
  protocolVersion: z.number().int().positive(),
  server: ServerInfoSchema,
});

export const ServerStatusResultSchema = z.object({
  version: z.string().min(1),
  protocolVersion: z.number().int().positive(),
  pid: z.number().int().positive(),
  startedAt: z.iso.datetime(),
  socketPath: z.string().min(1),
  clients: count,
  runners: count,
});

export const ServerStopParamsSchema = z.object({
  force: z.boolean().optional(),
});

// Without `force`, the server keeps running while runners are open.
export const ServerStopResultSchema = z.object({
  stopping: z.boolean(),
  runners: count,
});

export const ServerReleaseParamsSchema = z.object({
  session: z.string().min(1),
});

export const ServerReleaseResultSchema = z.object({
  session: z.string().min(1),
  released: z.boolean(),
});

const empty = z.object({});

const A2 = 'core-api (A2)';
const V16 = 'v16';

export const METHODS = {
  initialize: finalMethod(InitializeParamsSchema, InitializeResultSchema),
  'server.status': finalMethod(empty, ServerStatusResultSchema),
  'server.stop': finalMethod(ServerStopParamsSchema, ServerStopResultSchema),
  'server.release': finalMethod(ServerReleaseParamsSchema, ServerReleaseResultSchema),

  'state.snapshot': draft('changes-feed (A3)'),
  'state.subscribe': draft('changes-feed (A3)'),

  'workspace.list': draft(A2),
  'session.list': draft(A2),
  'session.create': draft(`${A2}, ${V16}`, ['profile', 'shadow', 'origin']),
  'session.resume': draft(A2),
  'session.close': draft(A2),

  'launch.suggest': draft('config (P2), kinds-registry (A4)'),
  'agent.create': draft(`${A2}, kinds-registry (A4), config (P2), brief-refs`, [
    'kind | workflow',
    'name',
    'instructions',
    'context',
    'backend',
    'model',
    'refs',
  ]),
  'agent.list': draft(A2),
  'agent.send': draft(A2),
  'agent.interrupt': draft('server step 2'),
  'agent.report': draft(A2),
  'agent.next': draft(A2),
  'agent.later': draft(A2),
  'agent.modify': draft(A2),
  'agent.close': draft(A2),

  'chat.history': draft('server step 2'),
  'chat.commands': draft('server step 3'),

  'questions.list': draft(`${V16}, ${A2}`),
  'questions.answer': draft(`${V16}, ${A2}`),
  'findings.list': draft(`${V16}, ${A2}`),
  'findings.decide': draft(`${V16}, ${A2}`),
  // A thread per item under discussion; it proposes, the human confirms through decide or answer.
  'discussion.open': draft(`${V16}, ${A2}`, ['agent', 'item', 'n']),
  'discussion.list': draft(`${V16}, ${A2}`),
  'discussion.propose': draft(`${V16}, ${A2}`, ['outcome']),

  'permission.resolve': draft('server step 4'),

  'kinds.list': draft('kinds-registry (A4)'),
  'kinds.show': draft('kinds-registry (A4)'),
  'kinds.check': draft('kinds-registry (A4)'),
  'workflows.list': draft('workflows (A5)'),
  'workflows.show': draft('workflows (A5)'),
  'workflows.check': draft('workflows (A5)'),
  'profiles.list': draft('config (P2)'),
  'profiles.show': draft('config (P2)'),
  'profiles.check': draft('config (P2)'),

  'config.show': draft('config (P2)', ['sources']),

  'ref.add': draft('brief-refs'),
  'ref.list': draft('brief-refs'),
  'ref.remove': draft('brief-refs'),
  'notes.list': draft(A2),
  'context.files': draft('context-files'),

  find: draft('search'),

  'plan.show': draft('plans (A6)'),
  'plan.approve': draft('plans (A6)'),
  'waves.launch': draft('server step 6'),

  'apply.enqueue': draft('server step 5'),
  'apply.status': draft('server step 5'),

  'decisions.list': draft('decisions (B3)'),
  'decide.stats': draft('decisions (B3)'),

  'autonomy.set': draft('server step 10', ['level', 'profile', 'shadow']),
  'supervisor.status': draft('server step 10'),
  'supervisor.stop': draft('server step 10'),
  'pilot.takeOver': draft('server step 10'),

  'task.start': draft('server step 11', [
    'template',
    'workspace',
    'goal',
    'inputs',
    'origin',
    'dedupeKey',
  ]),
  'tasks.list': draft('server step 11'),
  'tasks.check': draft('server step 11'),
} as const satisfies Record<string, FinalMethod | Draft>;

export type Methods = typeof METHODS;
export type MethodName = keyof Methods;
export type FinalMethodName = {
  [M in MethodName]: Methods[M] extends FinalMethod ? M : never;
}[MethodName];

export type MethodParams<M extends MethodName> =
  Methods[M] extends FinalMethod<infer P> ? z.input<P> : unknown;

export type MethodResult<M extends MethodName> =
  Methods[M] extends FinalMethod<z.ZodType, infer R> ? z.output<R> : unknown;

export function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(METHODS, name);
}
