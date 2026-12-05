import { type CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { Carnet } from '../carnet.ts';
import { openCarnet, type OpenCarnetOptions } from '../carnet.ts';
import { CarnetError } from '../errors.ts';
import type { z } from 'zod';
import { INSTRUCTIONS } from './instructions.ts';
import {
  createSessionResolver,
  type SessionResolver,
  type SessionResolverOptions,
} from './session.ts';
import { TOOLS } from './tools.ts';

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

function leanInputSchema(schema: z.ZodObject): z.ZodObject {
  const standard = schema['~standard'];
  const lean =
    (convert: (options: { target: string }) => JsonSchema) => (options: { target: string }) =>
      leanJsonSchema(convert(options)) as JsonSchema;
  return {
    '~standard': {
      ...standard,
      jsonSchema: {
        input: lean(standard.jsonSchema.input),
        output: lean(standard.jsonSchema.output),
      },
    },
  } as unknown as z.ZodObject;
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
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: leanInputSchema(tool.schema) },
      (args: Record<string, unknown>): CallToolResult => {
        try {
          const { carnet, resolver } = open();
          const sessionId = resolver.resolve(args.session as string | undefined);
          const out = tool.run(carnet, sessionId, args);
          options.afterTool?.(carnet, sessionId);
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
