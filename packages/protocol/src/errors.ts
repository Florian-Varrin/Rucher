export const ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  CARNET_ERROR: -32000,
  PROTOCOL_MISMATCH: -32001,
  SERVER_UNAVAILABLE: -32002,
  NOT_SUPPORTED: -32003,
  FORBIDDEN: -32004,
  SUPERSEDED: -32005,
} as const;

export type ErrorName = keyof typeof ERROR_CODES;

export interface ErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

// What a PROTOCOL_MISMATCH carries. `version`, `runners` and `busy` come from servers that refuse
// the handshake themselves; an older one sends `server` and `client` only.
export interface ProtocolMismatchData {
  server: number;
  client: number;
  version?: string;
  runners?: number;
  busy?: number;
}

export class ProtocolError extends Error {
  override readonly name = 'ProtocolError';
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }

  static from(error: ErrorObject): ProtocolError {
    return new ProtocolError(error.code, error.message, error.data);
  }

  toErrorObject(): ErrorObject {
    return this.data === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, data: this.data };
  }
}

export function protocolMismatch(error: unknown): ProtocolMismatchData | null {
  if (!(error instanceof ProtocolError) || error.code !== ERROR_CODES.PROTOCOL_MISMATCH)
    return null;
  const data = error.data as Partial<ProtocolMismatchData> | undefined;
  if (typeof data?.server !== 'number' || typeof data.client !== 'number') return null;
  return data as ProtocolMismatchData;
}

export const TIMED_OUT = 'timed-out';

export function isTimeout(error: unknown): boolean {
  return (
    error instanceof ProtocolError &&
    (error.data as { kind?: string } | undefined)?.kind === TIMED_OUT
  );
}

export const INVALID_RESULT = 'invalid-result';

// The result of `method` did not match its schema: the server and the client differ.
export function invalidResultMethod(error: unknown): string | null {
  if (!(error instanceof ProtocolError) || error.code !== ERROR_CODES.INTERNAL_ERROR) return null;
  const data = error.data as { kind?: string; method?: string } | undefined;
  return data?.kind === INVALID_RESULT && typeof data.method === 'string' ? data.method : null;
}
