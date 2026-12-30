import {
  type Attachment,
  AttachmentInputSchema,
  type AttachmentInput,
  AttachmentSchema,
  type Deliverable,
  DELIVERABLES,
  DeliverableSchema,
  ProducedSchema,
  type Produced,
  RecommendedThenSchema,
  type RecommendedThen,
  RucherError,
} from '@rucher/protocol';
import * as z from 'zod/v4';

export { type Deliverable, DELIVERABLES };
export const deliverable = DeliverableSchema;

export {
  type Attachment,
  AttachmentInputSchema as attachmentInput,
  type AttachmentInput,
  AttachmentSchema as attachment,
  ProducedSchema as produced,
  type Produced,
  RecommendedThenSchema as recommendedThen,
  type RecommendedThen,
};
export const attachments = z.array(AttachmentSchema);
export const attachmentsInput = z.array(AttachmentInputSchema);

// Snapshots are shaped by their owners (kinds, profiles); Carnet only keeps them as JSON objects.
export const snapshot = z.record(z.string(), z.unknown());
export type Snapshot = z.infer<typeof snapshot>;
export const providerData = z.record(z.string(), z.unknown());
export type ProviderData = z.infer<typeof providerData>;

export function toJsonColumn<T>(
  schema: z.ZodType<T>,
  value: T | null | undefined,
  field: string,
): string | null {
  if (value === null || value === undefined) return null;
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new RucherError('INVALID_JSON', `Invalid ${field}: ${z.prettifyError(parsed.error)}`);
  }
  return JSON.stringify(parsed.data);
}

// A value written by another version may no longer fit: it reads as absent rather than failing
// every read of the row.
export function fromJsonColumn<T>(schema: z.ZodType<T>, text: string | null): T | null {
  if (text === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
