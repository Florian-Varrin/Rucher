import { createMcpHandler } from '@modelcontextprotocol/server';
import { type AgentRuntime, type CallerIdentity, type Carnet } from '@rucher/core';
import { createCarnetServer } from './server.ts';

export interface HttpHandlerOptions {
  // The Carnet of the session a caller belongs to.
  carnetOf: (session: string) => Carnet;
  // The identity a token stands for; undefined for an unknown or revoked token.
  identify: (token: string) => CallerIdentity | undefined;
  afterTool?: ((carnet: Carnet, sessionId: string) => void) | undefined;
  runtime?: AgentRuntime | undefined;
  onerror?: ((error: Error) => void) | undefined;
}

export interface HttpHandler {
  fetch(request: Request): Promise<Response>;
  close(): Promise<void>;
}

function bearer(request: Request): string | undefined {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1];
}

/** The Rucher MCP over streamable HTTP, stateless: each request is served as its token's caller. */
export function createHttpHandler(options: HttpHandlerOptions): HttpHandler {
  const handler = createMcpHandler(
    ({ authInfo }) => {
      const identity = authInfo?.extra?.identity as CallerIdentity;
      return createCarnetServer({
        carnet: () => options.carnetOf(identity.session),
        identity,
        mode: 'server',
        afterTool: options.afterTool,
        runtime: options.runtime,
      });
    },
    options.onerror ? { onerror: options.onerror } : {},
  );
  return {
    async fetch(request) {
      const token = bearer(request);
      const identity = token === undefined ? undefined : options.identify(token);
      if (!token || !identity) {
        return new Response('Unknown or missing token', {
          status: 401,
          headers: { 'WWW-Authenticate': 'Bearer' },
        });
      }
      return handler.fetch(request, {
        authInfo: { token, clientId: 'rucher', scopes: [], extra: { identity } },
      });
    },
    close: () => handler.close(),
  };
}
