import type * as z from 'zod/v4';

export interface FinalMethod<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  status: 'final';
  params: P;
  result: R;
}

export interface FinalEvent<P extends z.ZodType = z.ZodType> {
  status: 'final';
  payload: P;
}

// A reserved name whose schema the item named in `filledBy` writes.
export interface Draft {
  status: 'draft';
  filledBy: string;
  reserved?: readonly string[];
}

export function finalMethod<P extends z.ZodType, R extends z.ZodType>(
  params: P,
  result: R,
): FinalMethod<P, R> {
  return { status: 'final', params, result };
}

export function finalEvent<P extends z.ZodType>(payload: P): FinalEvent<P> {
  return { status: 'final', payload };
}

export function draft(filledBy: string, reserved?: readonly string[]): Draft {
  return reserved ? { status: 'draft', filledBy, reserved } : { status: 'draft', filledBy };
}
