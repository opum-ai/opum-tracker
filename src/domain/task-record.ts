import { z } from "zod";

/**
 * The authored task record, mirroring opum-tasks' `taskSchema`
 * (`src/domain/tasks/tasks.ts` at a5cf58b24da1b69309d8a9a0666cc70cac075d15).
 * Unknown extra fields are preserved (passthrough): the contract is open, and
 * a future additive field must not make today's tracker fail.
 *
 * STRUCTURAL validation only. Cross-record alias/canonical-id uniqueness and
 * gate-history replay are out of scope here; the loader separately fails closed
 * on a duplicate task id across the record locations. Version handling lives in
 * `src/domain/record-version.ts`, the one place the rule is known.
 */
const canonicalIdPattern = /^[A-Za-z][A-Za-z0-9]*-[1-9][0-9]*$/;
const milestoneIdPattern = /^M-[1-9][0-9]*$/;

const checkItemSchema = z.object({
  index: z.number().int().min(0),
  text: z.string(),
  checked: z.boolean(),
});
const checkListSchema = z.array(z.union([z.string(), checkItemSchema]));

export const taskRecordSchema = z
  .object({
    id: z.string().regex(canonicalIdPattern),
    aliases: z.array(z.string().min(1)),
    title: z.string().min(1),
    status: z.string().min(1),
    summary: z.string().optional(),
    description: z.string().optional(),
    priority: z.string().optional(),
    type: z.string().optional(),
    ordinal: z.number().finite().optional(),
    acceptanceCriteria: checkListSchema,
    definitionOfDone: checkListSchema,
    plan: z.array(z.string()),
    implementationNotes: z.array(z.string()),
    comments: z.array(
      z.object({
        id: z.string().min(1),
        authorId: z.string().min(1),
        body: z.string(),
        createdAt: z.string().min(1),
      }),
    ),
    labels: z.array(z.string()),
    documentation: z.array(z.string()),
    parentId: z.string().optional(),
    dependencies: z.array(z.string()),
    assignees: z.array(z.string()).optional(),
    references: z.array(z.string()).optional(),
    modifiedFiles: z.array(z.string()).optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    finalSummary: z.string().optional(),
    milestoneId: z.string().regex(milestoneIdPattern).optional(),
    blockers: z.array(
      z.object({
        kind: z.enum(["opened", "cleared"]),
        blockId: z.string().min(1),
        actorId: z.string().min(1),
        at: z.string().min(1),
        reason: z.string().optional(),
        evidence: z.array(z.string()).optional(),
      }),
    ),
    gates: z.array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        blocking: z.boolean().optional(),
        state: z.enum(["pending", "satisfied"]),
        evidence: z.array(z.string()),
        satisfiedBy: z.string().min(1).optional(),
      }),
    ),
    gateEvents: z.array(z.unknown()),
    claim: z
      .object({
        holderId: z.string().min(1),
        leaseGeneration: z.string().min(1),
        expiresAt: z.string().min(1),
      })
      .optional(),
    source: z
      .object({
        system: z.string().min(1),
        reference: z.string().min(1),
        importedAt: z.string().optional(),
      })
      .optional(),
    unresolvedAtCompletion: z
      .object({
        acceptanceCriteria: z.array(
          z.object({ index: z.number().int().min(0), text: z.string() }),
        ),
        definitionOfDone: z.array(
          z.object({ index: z.number().int().min(0), text: z.string() }),
        ),
      })
      .optional(),
    // Lenient on read by design, exactly as Tasks reads it.
    resolution: z
      .object({
        kind: z.string().min(1),
        survivor: z.string().min(1).optional(),
      })
      .optional(),
    // Preserved so a record round-trips; the version rule is elsewhere.
    $schema: z.string().optional(),
    schemaVersion: z.number().optional(),
  })
  .passthrough();

export type TaskRecord = z.infer<typeof taskRecordSchema>;
