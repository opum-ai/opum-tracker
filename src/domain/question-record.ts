import { z } from "zod";

/**
 * A question record as `questions/Q-*.json` stores it, mirroring opum-tasks'
 * `questionRecordSchema` (`src/domain/questions/questions.ts`). Read-only: Opum
 * Tracker never writes this family (OTRK-4, ruling 2).
 *
 * `.passthrough()` keeps the contract open, as the task-record schema reads.
 */
const questionIdPattern = /^Q-[1-9][0-9]*$/;

const questionOptionSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  description: z.string(),
});

const questionAnswerSchema = z.object({
  choice: z.string().min(1).optional(),
  text: z.string().min(1).optional(),
  answeredAt: z.string().min(1),
  actor: z.string().min(1),
  via: z.string().min(1).optional(),
});

const questionWithdrawalSchema = z.object({
  reason: z.string().min(1),
  by: z.string().min(1),
  at: z.string().min(1),
});

export const questionRecordSchema = z
  .object({
    id: z.string().regex(questionIdPattern),
    title: z.string().min(1),
    context: z.string().optional(),
    options: z.array(questionOptionSchema),
    recommended: z.string().min(1).optional(),
    status: z.enum(["open", "answered", "withdrawn"]),
    answer: questionAnswerSchema.optional(),
    withdrawal: questionWithdrawalSchema.optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .passthrough();

export type QuestionRecord = z.infer<typeof questionRecordSchema>;

/** A question file is `Q-<n>.json`; anything else in `questions/` is ignored,
 * exactly as opum-tasks' repository ignores it. */
export const QUESTION_FILE_PATTERN = /^Q-[1-9][0-9]*\.json$/;

export function questionSequence(id: string): number {
  return Number(id.slice("Q-".length));
}
