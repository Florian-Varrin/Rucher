import * as z from 'zod/v4';
import { CarnetError } from './errors.ts';

export const DELIVERABLES = ['report', 'questions', 'plan', 'findings', 'worktree'] as const;
export const deliverable = z.enum(DELIVERABLES);
export type Deliverable = z.infer<typeof deliverable>;

const agentId = z.number().int().positive();
const planStep = z.union([z.number().int().positive(), z.string().min(1)]);

function attachmentShapes<Agent extends z.ZodType>(agent: Agent) {
  return [
    z.object({ type: z.literal('ref'), id: z.number().int().positive() }),
    z.object({
      type: z.literal('deliverable'),
      agent,
      section: z.enum(['plan', 'report', 'step']),
      step: planStep.optional(),
    }),
    z.object({ type: z.literal('for_main'), agent }),
    z.object({
      type: z.literal('findings'),
      review: agent,
      n: z.array(z.number().int().min(1)).min(1),
    }),
    z
      .object({
        type: z.literal('notes'),
        ids: z.array(z.number().int().positive()).min(1).optional(),
        query: z.string().min(1).optional(),
      })
      .refine((notes) => notes.ids !== undefined || notes.query !== undefined, {
        message: 'notes needs ids or a query',
      }),
  ] as const;
}

export const attachment = z.discriminatedUnion('type', attachmentShapes(agentId));
export type Attachment = z.infer<typeof attachment>;
export const attachments = z.array(attachment);

// What a caller passes before resolution: an agent by name, or a document by path that becomes a
// ref once stored.
export const attachmentInput = z.discriminatedUnion('type', [
  ...attachmentShapes(z.union([agentId, z.string().min(1)])),
  z.object({ type: z.literal('doc'), path: z.string().min(1) }),
]);
export type AttachmentInput = z.infer<typeof attachmentInput>;
export const attachmentsInput = z.array(attachmentInput);

export const produced = z.array(deliverable).min(1);
export type Produced = z.infer<typeof produced>;

export const recommendedThen = z.object({ option: z.string().min(1), reason: z.string().min(1) });
export type RecommendedThen = z.infer<typeof recommendedThen>;

// Snapshots are shaped by their owners (kinds, profiles); Carnet only keeps them as JSON objects.
export const snapshot = z.record(z.string(), z.unknown());
export type Snapshot = z.infer<typeof snapshot>;

export function toJsonColumn<T>(
  schema: z.ZodType<T>,
  value: T | null | undefined,
  field: string,
): string | null {
  if (value === null || value === undefined) return null;
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new CarnetError('INVALID_JSON', `Invalid ${field}: ${z.prettifyError(parsed.error)}`);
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
