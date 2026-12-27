import * as z from 'zod/v4';

const itemNumber = z.number().int().min(1);
const agentId = z.number().int().positive();

// Chosen lines of a document, as `10` or `10-40`, counted from 1.
const lines = z
  .string()
  .refine((value) => {
    const [, from, to = from] = /^(\d+)(?:-(\d+))?$/.exec(value) ?? [];
    return Number(from) >= 1 && Number(to) >= Number(from);
  }, 'lines are written 10 or 10-40')
  .optional();

function attachmentShapes<Agent extends z.ZodType>(agent: Agent) {
  return [
    z.object({ type: z.literal('ref'), id: z.number().int().positive(), lines }),
    z.object({
      type: z.literal('deliverable'),
      agent,
      section: z.enum(['plan', 'report']),
    }),
    z.object({ type: z.literal('for_main'), agent }),
    z.object({
      type: z.literal('findings'),
      review: agent,
      n: z.array(itemNumber).min(1),
    }),
  ] as const;
}

export const AttachmentSchema = z.discriminatedUnion('type', attachmentShapes(agentId));
export type Attachment = z.infer<typeof AttachmentSchema>;

// What a caller passes before resolution: an agent by name, or a document by path that becomes a
// ref once stored.
export const AttachmentInputSchema = z.discriminatedUnion('type', [
  ...attachmentShapes(z.union([agentId, z.string().min(1)])),
  z.object({ type: z.literal('doc'), path: z.string().min(1), lines }),
]);
export type AttachmentInput = z.infer<typeof AttachmentInputSchema>;
