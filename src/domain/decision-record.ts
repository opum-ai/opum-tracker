import { z } from "zod";

/**
 * A decision as `planning.json` stores it, mirroring opum-tasks'
 * `decisionSchema` (`src/domain/planning/planning.ts`). Read-only: Opum Tracker
 * never writes this family (OTRK-4, ruling 2).
 *
 * `.passthrough()` keeps the contract open: a future additive field must not
 * make today's tracker fail, exactly as the task-record schema reads.
 */
const decisionIdPattern = /^DEC-[1-9][0-9]*$/;
const decisionScopePattern = /^(?:cross-repo|component:.+)$/;

export const decisionRecordSchema = z
  .object({
    id: z.string().regex(decisionIdPattern),
    title: z.string().min(1),
    context: z.string().optional(),
    outcome: z.string().min(1),
    status: z.enum([
      "proposed",
      "accepted",
      "superseded",
      "rejected",
      "withdrawn",
    ]),
    source: z.string().min(1).optional(),
    decidedBy: z.enum(["operator", "opum-doc"]).optional(),
    scope: z.string().regex(decisionScopePattern).optional(),
    adrs: z.array(z.string().min(1)).optional(),
    supersedes: z.array(z.string().min(1)).optional(),
    // OTRK-4 AC4: shown "when present". Tasks' declared schema has no
    // timestamp, so this is read leniently rather than required.
    at: z.string().min(1).optional(),
  })
  .passthrough();

export type DecisionRecord = z.infer<typeof decisionRecordSchema>;
