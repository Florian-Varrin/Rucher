import * as z from 'zod/v4';
import { ERROR_CODES, type ErrorObject, ProtocolError } from './errors.ts';

export const IdSchema = z.union([z.string(), z.number().int()]);
export type Id = z.infer<typeof IdSchema>;

export const ParamsSchema = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]);

export const ErrorObjectSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});

export const RequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: IdSchema,
  method: z.string().min(1),
  params: ParamsSchema.optional(),
});
export type Request = z.infer<typeof RequestSchema>;

export const NotificationSchema = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string().min(1),
  params: ParamsSchema.optional(),
});
export type Notification = z.infer<typeof NotificationSchema>;

export const SuccessResponseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: IdSchema,
  result: z.unknown(),
});
export type SuccessResponse = { jsonrpc: '2.0'; id: Id; result: unknown };

export const ErrorResponseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: IdSchema.nullable(),
  error: ErrorObjectSchema,
});
export type ErrorResponse = { jsonrpc: '2.0'; id: Id | null; error: ErrorObject };

export type Response = SuccessResponse | ErrorResponse;

export type Message =
  | { kind: 'request'; message: Request }
  | { kind: 'notification'; message: Notification }
  | { kind: 'response'; message: Response };

export function request(id: Id, method: string, params?: Request['params']): Request {
  return params === undefined
    ? { jsonrpc: '2.0', id, method }
    : { jsonrpc: '2.0', id, method, params };
}

export function notification(method: string, params?: Notification['params']): Notification {
  return params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
}

export function success(id: Id, result: unknown): SuccessResponse {
  return { jsonrpc: '2.0', id, result };
}

export function failure(id: Id | null, error: ErrorObject): ErrorResponse {
  return { jsonrpc: '2.0', id, error };
}

export function parseLine(line: string): Message {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new ProtocolError(ERROR_CODES.PARSE_ERROR, 'Parse error');
  }
  return classify(value);
}

export function classify(value: unknown): Message {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProtocolError(ERROR_CODES.INVALID_REQUEST, 'Invalid message');
  }
  if ('method' in value) {
    if ('id' in value) {
      const parsed = RequestSchema.safeParse(value);
      if (parsed.success) return { kind: 'request', message: parsed.data };
    } else {
      const parsed = NotificationSchema.safeParse(value);
      if (parsed.success) return { kind: 'notification', message: parsed.data };
    }
  } else if ('error' in value) {
    const parsed = ErrorResponseSchema.safeParse(value);
    if (parsed.success) {
      const { id, error } = parsed.data;
      return { kind: 'response', message: failure(id, toErrorObject(error)) };
    }
  } else if ('result' in value) {
    const parsed = SuccessResponseSchema.safeParse(value);
    if (parsed.success) {
      return { kind: 'response', message: success(parsed.data.id, parsed.data.result) };
    }
  }
  throw new ProtocolError(ERROR_CODES.INVALID_REQUEST, 'Invalid message');
}

function toErrorObject(error: z.infer<typeof ErrorObjectSchema>): ErrorObject {
  return error.data === undefined
    ? { code: error.code, message: error.message }
    : { code: error.code, message: error.message, data: error.data };
}
