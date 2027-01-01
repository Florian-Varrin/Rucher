import { ERROR_CODES, ProtocolError } from '@rucher/protocol';

export function notYet(name: string): never {
  throw new ProtocolError(ERROR_CODES.NOT_SUPPORTED, `${name} is not available yet`);
}
