import { z } from "zod";

/**
 * A milestone as `planning.json` stores it, mirroring opum-tasks'
 * `milestoneSchema` (`src/domain/planning/planning.ts`). Read-only: the Planner
 * never writes this family (OTRK-8, ruling A).
 *
 * `.passthrough()` keeps the contract open, as the task-record schema reads.
 */
export const milestoneRecordSchema = z
  .object({
    id: z.string().regex(/^M-[1-9][0-9]*$/),
    title: z.string().min(1),
    description: z.string().optional(),
    status: z.enum(["open", "closed"]),
    taskIds: z.array(z.string().min(1)),
    archived: z.boolean().optional(),
  })
  .passthrough();

export type MilestoneRecord = z.infer<typeof milestoneRecordSchema>;
