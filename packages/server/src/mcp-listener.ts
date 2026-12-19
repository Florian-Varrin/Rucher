import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { AgentRuntime, CarnetStore } from '@rucher/core';
import { createHttpHandler } from '@rucher/mcp';
import type { Tokens } from './tokens.ts';

export interface McpListener {
  url: string;
  close(): Promise<void>;
}

function toRequest(request: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : request;
  return new Request(new URL(request.url ?? '/', origin), {
    method: request.method ?? 'GET',
    headers,
    ...(body ? { body: Readable.toWeb(body) as ReadableStream, duplex: 'half' } : {}),
  });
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
): Promise<McpListener> {
  const handler = createHttpHandler({
    carnetOf: (session) => store.forSession(session),
    identify: (token) => tokens.identify(token),
    runtime,
    afterTool: afterTool ? () => afterTool() : undefined,
    onerror: (error) => log(`mcp: ${error.message}`),
  });
  const server = createServer((request, out) => {
    void (async () => {
      try {
        const address = server.address() as AddressInfo;
        const origin = `http://127.0.0.1:${address.port}`;
        await send(await handler.fetch(toRequest(request, origin)), out);
      } catch (error) {
        log(`mcp request failed: ${(error as Error).message}`);
        if (!out.headersSent) out.writeHead(500);
        out.end();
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
