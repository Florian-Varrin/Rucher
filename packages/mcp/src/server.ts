import { isDeepStrictEqual } from 'node:util';
import { LOAD_TWICE, type Mode, RucherError } from '@rucher/protocol';
import { type CallToolResult, McpServer, type ServerContext } from '@modelcontextprotocol/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import {
  type AgentRuntime,
  applyEffects,
  toolNoting,
  gateTool,
  gestureFailure,
  type Carnet,
  INSTRUCTIONS,
  openCarnet,
  type OpenCarnetOptions,
  runtimeFailure,
  SERVER_INSTRUCTIONS,
} from '@rucher/core';
import * as z from 'zod/v4';
import {
  createSessionResolver,
  type SessionResolver,
  type SessionResolverOptions,
} from '@rucher/core';
import { type ToolOutput, toolsFor } from '@rucher/core';

export const SERVER_NAME = 'rucher';
export const SERVER_VERSION = '0.0.0';

// Under which a harness names the tool call it sends.
const CALL_KEYS = ['claudecode/toolUseId'];

function callOf(meta: Record<string, unknown> | undefined): string | undefined {
  return CALL_KEYS.map((key) => meta?.[key]).find((id): id is string => typeof id === 'string');
}

// Well under the shortest limit a client puts on a silent call, two minutes.
const PROGRESS_MS = 30_000;

const GESTURES: ReadonlySet<string> = new Set(['interrupt', 'compact', 'pass-on']);

export interface CarnetServerOptions extends Omit<SessionResolverOptions, 'carnet'> {
  carnet: Carnet | (() => Carnet);
  // Which tools it exposes; interactive by default.
  mode?: Mode | undefined;
  // The session's harness asks the person through Rucher.
  asks?: boolean | undefined;
  // How often a call waiting on a person reports progress.
  progressMs?: number | undefined;
  afterTool?: ((carnet: Carnet, sessionId: string) => void) | undefined;
  // Carries out what a tool's write asks of the agents a server session runs.
  runtime?: AgentRuntime | undefined;
}

type JsonSchema = Record<string, unknown>;

// Zod's int bounds, the $schema URL, a type beside a const and what a free record says of its keys
// and values tell the model nothing, yet Claude
// Code keeps every tool definition in context: drop them from what tools/list advertises, while
// validation stays Zod's.
function leanJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(leanJsonSchema);
  if (!node || typeof node !== 'object') return node;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema') continue;
    if (key === 'maximum' && value === Number.MAX_SAFE_INTEGER) continue;
    if (key === 'minimum' && value === Number.MIN_SAFE_INTEGER) continue;
    if (key === 'type' && 'const' in node) continue;
    if (key === 'propertyNames' && isDeepStrictEqual(value, { type: 'string' })) continue;
    if (key === 'additionalProperties' && isDeepStrictEqual(value, {})) continue;
    out[key] = leanJsonSchema(value);
  }
  return out;
}

function takesSession(schema: z.ZodObject): boolean {
  return 'session' in schema.shape;
}

// Stripped silently, a session argument would land the write on the current session instead.
function sessionRefused(name: string): RucherError {
  return new RucherError('INVALID_INPUT', `${name} takes no session argument`);
}

// Stripped silently too, the former key would leave the agent placed somewhere else than asked.
function formerKeys(schema: z.ZodObject): string[] {
  return 'isolated' in schema.shape ? ['worktree'] : [];
}

// `level` is still taken where `load` is: the number means the same.
function withLoad(schema: z.ZodObject, args: Record<string, unknown>): Record<string, unknown> {
  const load = schema.shape['load'] as z.ZodType | undefined;
  if (!load || args['level'] === undefined) return args;
  if (args['load'] !== undefined) throw new RucherError('INVALID_INPUT', LOAD_TWICE);
  const parsed = load.safeParse(args['level']);
  if (!parsed.success) {
    throw new RucherError('INVALID_INPUT', parsed.error.issues[0]!.message);
  }
  return { ...args, load: parsed.data };
}

function leanInputSchema(advertised: z.ZodObject, validating: z.ZodObject): z.ZodObject {
  const standard = advertised['~standard'];
  const lean =
    (convert: (options: { target: string }) => JsonSchema) => (options: { target: string }) =>
      leanJsonSchema(convert(options)) as JsonSchema;
  return {
    '~standard': {
      ...validating['~standard'],
      jsonSchema: {
        input: lean(standard.jsonSchema.input),
        output: lean(standard.jsonSchema.output),
      },
    },
  } as unknown as z.ZodObject;
}

function errorResult(error: RucherError): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${error.code}: ${error.message}` }] };
}

// A client that gives up on a silent call starts its wait again on each report.
function reportProgress({ mcpReq }: ServerContext, every = PROGRESS_MS): (() => void) | undefined {
  const progressToken = mcpReq._meta?.progressToken;
  if (progressToken === undefined) return;
  let progress = 0;
  const timer = setInterval(() => {
    const params = { progressToken, progress: ++progress };
    // A call already gone hears nothing.
    void mcpReq.notify({ method: 'notifications/progress', params }).catch(() => {});
  }, every);
  return () => clearInterval(timer);
}

export function createCarnetServer(options: CarnetServerOptions): McpServer {
  let carnet: Carnet | undefined;
  let resolver: SessionResolver | undefined;
  const open = (): { carnet: Carnet; resolver: SessionResolver } => {
    carnet ??= typeof options.carnet === 'function' ? options.carnet() : options.carnet;
    resolver ??= createSessionResolver({ ...options, carnet });
    return { carnet, resolver };
  };
  const mode = options.mode ?? 'interactive';
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: mode === 'server' ? SERVER_INSTRUCTIONS : INSTRUCTIONS },
  );
  for (const tool of toolsFor(mode, { asks: options.asks })) {
    const former = formerKeys(tool.schema);
    const unadvertised = [
      ...(takesSession(tool.schema) ? [] : ['session']),
      ...('load' in tool.schema.shape ? ['level'] : []),
      ...former,
    ];
    const validating = tool.schema.extend(
      Object.fromEntries(unadvertised.map((key) => [key, z.unknown().optional()])),
    );
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: leanInputSchema(tool.schema, validating) },
      async (given: Record<string, unknown>, context): Promise<CallToolResult> => {
        try {
          const args = withLoad(tool.schema, given);
          if (!takesSession(tool.schema) && args.session !== undefined) {
            throw sessionRefused(tool.name);
          }
          if (former.some((key) => args[key] !== undefined)) {
            throw new RucherError('INVALID_INPUT', 'worktree is now isolated');
          }
          const { carnet, resolver } = open();
          resolver.bind(tool, args);
          const write = tool.access === 'write';
          const sessionId =
            takesSession(tool.schema) && args.session !== undefined
              ? resolver.resolve(args.session as string, { write })
              : resolver.resolve(undefined, { write });
          // Resolved only on demand: a read of another session must not fail or touch this one.
          const currentId = () => {
            try {
              return resolver.resolve();
            } catch {
              return undefined;
            }
          };
          if (tool.readsResources && options.runtime?.refreshResources) {
            const agent = carnet.agents.get(sessionId, String(args.name));
            if (agent) await options.runtime.refreshResources(agent.id);
          }
          const caller = resolver.boundAgent()?.id;
          // An orchestrator's turn is the user's by its own messages, not by the session's.
          const woken =
            resolver.boundAgent()?.role === 'orchestrator'
              ? !options.runtime?.heard?.(caller!)
              : options.runtime?.woken?.(sessionId);
          const { runtime } = options;
          const busy =
            runtime?.atWork &&
            ((agent: number) => runtime.atWork!(agent) || !!runtime.goesOn?.(agent));
          const held = gateTool(carnet, sessionId, tool, args, caller, woken, busy);
          if (held) {
            options.afterTool?.(carnet, sessionId);
            return { content: [{ type: 'text', text: held.waits }] };
          }
          const noting = toolNoting(
            carnet,
            options.runtime,
            tool,
            sessionId,
            args,
            caller,
            callOf(context.mcpReq._meta),
          );
          let out: ToolOutput;
          try {
            out = tool.run(carnet, sessionId, args, currentId, options.runtime, caller);
          } catch (error) {
            return noting.refused(error);
          }
          noting.ran(out);
          // An apply, its check or a commit may outlast the client's wait too.
          const stop =
            out.later || out.pending || out.effects?.length
              ? reportProgress(context, options.progressMs)
              : undefined;
          try {
            let text = out.later ? await out.later.catch(noting.refused) : out.text;
            await noting.settled(out);
            if (write) options.afterTool?.(carnet, sessionId);
            if (out.pending) {
              const { signal } = context.mcpReq;
              if (out.abandoned) {
                const gone = () => {
                  stop?.();
                  out.abandoned!();
                };
                if (signal.aborted) gone();
                else signal.addEventListener('abort', gone, { once: true });
              }
              const answer = await out.pending;
              text = answer.text;
              if (!context.mcpReq.signal.aborted) answer.answered?.();
            }
            if (out.effects?.length && options.runtime) {
              // The write is done: an error here would tell the model it was not.
              try {
                const unpauses =
                  caller === undefined || carnet.agents.byId(caller)?.role === 'orchestrator';
                await applyEffects(options.runtime, out.effects, noting.interrupted, {
                  unpauses,
                });
                text = out.applied?.() ?? text;
              } catch (error) {
                const { message } = error as Error;
                noting.failed(message);
                // These save nothing: their answer is the failure alone.
                if (out.effects.every(({ type }) => GESTURES.has(type))) {
                  text = gestureFailure(message);
                } else text += `\n${runtimeFailure(message)}`;
              }
            }
            return { content: [{ type: 'text', text }] };
          } finally {
            stop?.();
          }
        } catch (error) {
          if (error instanceof RucherError) return errorResult(error);
          throw error;
        }
      },
    );
  }
  return server;
}

export interface ServeCarnetOptions extends OpenCarnetOptions {
  carnet?: Carnet;
  ppid?: number;
  afterTool?: CarnetServerOptions['afterTool'];
}

export function serveCarnet(options: ServeCarnetOptions): StdioServerHandle {
  const carnet = options.carnet ?? (() => openCarnet(options));
  return serveStdio(
    () =>
      createCarnetServer({
        carnet,
        env: options.env,
        ppid: options.ppid,
        cwd: options.cwd,
        afterTool: options.afterTool,
      }),
    { onerror: (error) => console.error(`[carnet] ${error.message}`) },
  );
}
