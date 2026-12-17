import { createHash, randomBytes } from 'node:crypto';
import type { CallerIdentity } from '@rucher/core';

// Keyed by digest, so a lookup's timing never depends on the secret itself.
function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// In memory only: a restarted server mints new ones, so a token never outlives its runner.
export class Tokens {
  private readonly identities = new Map<string, CallerIdentity>();

  mint(identity: CallerIdentity): string {
    const token = randomBytes(32).toString('base64url');
    this.identities.set(digest(token), identity);
    return token;
  }

  identify(token: string): CallerIdentity | undefined {
    return this.identities.get(digest(token));
  }

  revoke(token: string): void {
    this.identities.delete(digest(token));
  }
}
