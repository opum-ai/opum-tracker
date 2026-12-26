/**
 * data/answers.ts — checks what a command answered, against the fields Tracker
 * uses. An unknown extra field is fine, a missing one isn't. An answer that
 * can't be read or is cut off is an error, never an empty list.
 */
import { z } from "zod";

import { decisionRecordSchema } from "../domain/decision-record.ts";
import { milestoneRecordSchema } from "../domain/milestone-record.ts";
import { questionRecordSchema } from "../domain/question-record.ts";
import { TASK_PATH_PATTERN } from "../model/records.ts";

/** At most this many errors of one answer are reported, each this long. */
export const MAX_ERRORS = 5;
export const MAX_ERROR_LENGTH = 200;

// `--fields` answers null for a field the record doesn't have, so these are
// nullable and still required.
const taskRowSchema = z.object({
  id: z.string().min(1),
  aliases: z.array(z.string()),
  title: z.string(),
  status: z.string(),
  labels: z.array(z.string()),
  acceptanceCriteria: z.array(
    z.union([z.string(), z.object({ checked: z.boolean() })]),
  ),
  updatedAt: z.string().nullable(),
  priority: z.string().nullable(),
  type: z.string().nullable(),
  assignees: z.array(z.string()).nullable(),
  ordinal: z.number().nullable(),
  milestoneId: z.string().nullable(),
  dependencies: z.array(z.string()),
  path: z.string().regex(TASK_PATH_PATTERN),
});

/** The fields asked of `task list`: exactly the ones checked. */
export const TASK_FIELDS: readonly string[] = Object.keys(taskRowSchema.shape);

function envelope<Name extends string, Row extends z.ZodType>(
  name: Name,
  row: Row,
) {
  return z.object({
    schemaVersion: z.literal(1),
    contractVersion: z.literal(1),
    kind: z.literal(name),
    data: z.array(row),
  });
}

const SCHEMAS = {
  tasks: envelope("task.list", taskRowSchema),
  ready: envelope("task.list", z.object({ id: z.string().min(1) })),
  questions: envelope("question.list", questionRecordSchema),
  decisions: envelope("decision.list", decisionRecordSchema),
  milestones: envelope("milestone.list", milestoneRecordSchema),
  drafts: envelope(
    "draft.list",
    z.object({ id: z.string().min(1), title: z.string() }),
  ),
};

export type AnswerKind = keyof typeof SCHEMAS;

export type Checked<K extends AnswerKind> =
  | {
      readonly ok: true;
      readonly data: z.infer<(typeof SCHEMAS)[K]>["data"];
    }
  | { readonly ok: false; readonly errors: readonly string[] };

/** An error's text on one line, at most {@link MAX_ERROR_LENGTH} long. */
export function cut(text: string): string {
  const line = text.replace(/\s+/g, " ");
  return line.length > MAX_ERROR_LENGTH
    ? `${line.slice(0, MAX_ERROR_LENGTH - 1)}…`
    : line;
}

export function checkAnswer<K extends AnswerKind>(
  kind: K,
  stdout: string,
): Checked<K> {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return { ok: false, errors: ["the answer is not complete JSON"] };
  }
  const parsed = SCHEMAS[kind].safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data.data } as Checked<K>;
  return {
    ok: false,
    errors: parsed.error.issues
      .slice(0, MAX_ERRORS)

      .map((issue) =>
        cut(`${issue.path.join(".") || "<root>"} ${issue.message}`),
      ),
  };
}
