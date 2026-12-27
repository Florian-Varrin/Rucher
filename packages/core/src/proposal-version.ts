import { createHash } from 'node:crypto';
import type { LaunchProposalFields } from '@rucher/protocol';

/** Tells what a client read of a proposal from what it holds now. */
export function proposalVersion(fields: LaunchProposalFields): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);
}
