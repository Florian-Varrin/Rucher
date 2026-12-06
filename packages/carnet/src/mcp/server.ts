import { type CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { Agent } from '../agents.ts';
import type { Carnet } from '../carnet.ts';
import { openCarnet, type OpenCarnetOptions } from '../carnet.ts';
import { CarnetError } from '../errors.ts';
import { sanitizeNote } from '../status/note.ts';
import * as z from 'zod/v4';
import { INSTRUCTIONS } from './instructions.ts';
import {
  createSessionResolver,
  type SessionResolver,
  type SessionResolverOptions,
} from './session.ts';
import { type ToolDefinition, TOOLS } from './tools.ts';

export const SERVER_NAME = 'carnet';
export const SERVER_VERSION = '0.0.0';

export interface CarnetServerOptions extends Omit<SessionResolverOptions, 'carnet'> {
  carnet: Carnet | (() => Carnet);
  afterTool?: ((carnet: Carnet, sessionId: string) => void) | undefined;
}

type JsonSchema = Record<string, unknown>;

// Zod's int bounds, the $schema URL and a type beside a const tell the model nothing, yet Claude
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
    out[key] = leanJsonSchema(value);
  }
  return out;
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

// Older plugins told the model to pass session on write tools; stripped silently, the write
// would land on the current session instead of the one named.
function takesSession(schema: z.ZodObject): boolean {
  return 'session' in schema.shape;
}

function sessionOutdated(name: string): CarnetError {
  return new CarnetError(
    'PLUGIN_OUTDATED',
    `${name} takes no session argument: this plugin is older than the rucher CLI. Update the plugin and restart the session.`,
  );
}

// A server-launched agent acts only as itself: a name or agent argument must be its own, and an
// omitted agent on a write is this agent, not the main.
function bindArgs(tool: ToolDefinition, args: Record<string, unknown>, bound?: Agent): void {
  if (!bound) return;
  if (tool.caller === 'main') {
    throw new CarnetError('AGENT_BOUND', `${tool.name} is for the main agent, not ${bound.name}`);
  }
  for (const key of ['name', 'agent']) {
    const value = args[key];
    if (typeof value === 'string' && sanitizeNote(value) !== bound.name) {
      throw new CarnetError('AGENT_BOUND', `${bound.name} can only act as itself, not ${value}`);
    }
  }
  if (tool.access === 'write' && 'agent' in tool.schema.shape && args.agent === undefined) {
    args.agent = bound.name;
  }
}

function errorResult(error: CarnetError): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${error.code}: ${error.message}` }] };
}

export function createCarnetServer(options: CarnetServerOptions): McpServer {
  let carnet: Carnet | undefined;
  let resolver: SessionResolver | undefined;
  const open = (): { carnet: Carnet; resolver: SessionResolver } => {
    carnet ??= typeof options.carnet === 'function' ? options.carnet() : options.carnet;
    resolver ??= createSessionResolver({ ...options, carnet });
    return { carnet, resolver };
  };
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );
  for (const tool of TOOLS) {
    const validating = takesSession(tool.schema)
      ? tool.schema
      : tool.schema.extend({ session: z.unknown().optional() });
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: leanInputSchema(tool.schema, validating) },
      (args: Record<string, unknown>): CallToolResult => {
        try {
          if (!takesSession(tool.schema) && args.session !== undefined) {
            throw sessionOutdated(tool.name);
          }
          const { carnet, resolver } = open();
          bindArgs(tool, args, resolver.boundAgent());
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
          const out = tool.run(carnet, sessionId, args, currentId);
          if (write) options.afterTool?.(carnet, sessionId);
          return { content: [{ type: 'text', text: out.text }] };
        } catch (error) {
          if (error instanceof CarnetError) return errorResult(error);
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

export function serveCarnet(options: ServeCarnetOptions = {}): StdioServerHandle {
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
