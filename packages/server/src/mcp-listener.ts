import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import type { AgentRuntime, CarnetStore } from '@rucher/core';
import { createHttpHandler } from '@rucher/mcp';
import type { Tokens } from './tokens.ts';

export interface McpListener {
  url: string;
  close(): Promise<void>;
}

function toRequest(
  request: IncomingMessage,
  origin: string,
  body: string | undefined,
  signal: AbortSignal,
): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  return new Request(new URL(request.url ?? '/', origin), {
    method: request.method ?? 'GET',
    headers,
    signal,
    ...(body === undefined ? {} : { body }),
  });
}

interface Message {
  id?: unknown;
  method?: unknown;
  params?: { requestId?: unknown };
}

function messageOf(body: string | undefined): Message {
  try {
    return (JSON.parse(body ?? '') as Message | null) ?? {};
  } catch {
    return {};
  }
}

async function send(response: Response, out: ServerResponse): Promise<void> {
  out.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) {
    out.end();
    return;
  }
  for await (const chunk of response.body) out.write(chunk);
  out.end();
}

// Loopback only, and every request carries its runner's token.
export async function startMcpListener(
  store: CarnetStore,
  tokens: Tokens,
  log: (line: string) => void,
  runtime?: AgentRuntime,
  afterTool?: () => void,
  // Called before each tool call of a session's own, and its result after.
  sessionCall?: (session: string) => () => void,
): Promise<McpListener> {
  const handler = createHttpHandler({
    carnetOf: (session) => store.forSession(session),
    identify: (token) => tokens.identify(token),
    runtime,
    afterTool: afterTool ? () => afterTool() : undefined,
    onerror: (error) => log(`mcp: ${error.message}`),
  });
  // The calls under way, by caller and request id.
  const calls = new Map<string, AbortController>();
  const server = createServer((request, out) => {
    void (async () => {
      let call: string | undefined;
      try {
        const address = server.address() as AddressInfo;
        const origin = `http://127.0.0.1:${address.port}`;
        const body =
          request.method === 'GET' || request.method === 'HEAD' ? undefined : await text(request);
        const { id, method, params } = messageOf(body);
        const key = (of: unknown) => `${request.headers.authorization} ${String(of)}`;
        // A tool can then tell its answer was lost: the caller cancelled, or hung up.
        const cut = new AbortController();
        out.on('close', () => {
          if (!out.writableFinished) cut.abort();
        });
        if (method === 'notifications/cancelled') calls.get(key(params?.requestId))?.abort();
        else if (method === 'tools/call') calls.set((call = key(id)), cut);
        const bearer = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
        const caller = method === 'tools/call' ? tokens.identify(bearer) : undefined;
        const done = caller && !caller.agent ? sessionCall?.(caller.session) : undefined;
        const response = await handler.fetch(toRequest(request, origin, body, cut.signal));
        done?.();
        await send(response, out);
      } catch (error) {
        log(`mcp request failed: ${(error as Error).message}`);
        if (!out.headersSent) out.writeHead(500);
        out.end();
      } finally {
        if (call !== undefined) calls.delete(call);
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    async close() {
      await handler.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
