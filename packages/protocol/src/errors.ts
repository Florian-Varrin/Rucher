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
