import { createHash } from 'node:crypto';
import type { LaunchProposalFields } from '@rucher/protocol';

const hashed = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

/** Tells what a client read of a proposal, and of where its job delivers, from what holds now. */
export function proposalVersion(fields: LaunchProposalFields, destination?: string): string {
  return hashed(destination === undefined ? fields : [fields, destination]);
}
