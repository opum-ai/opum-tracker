import { TrackerRecordError } from "../../src/adapters/records/codec.ts";
import {
  type MilestoneRecord,
  milestoneRecordSchema,
} from "../../src/domain/milestone-record.ts";
import {
  assertUniqueById,
  type DecisionFileSystem,
  planningFileSystem,
  readPlanningDocument,
} from "./old-decisions.ts";
import type { LoadedRecord } from "./old-load-tracker.ts";

/**
 * OTRK-8, Planner ruling A (opum-doc on the operator's behalf, 2026-12-11):
 * "Source: planning.json `.milestones[]`, read as `.opum/tasks/` first, then
 * `.quest/` ... Each milestone shows id, title, status and description, plus
 * its linked tasks through taskIds. Each linked task shows its own current
 * status, in file order. ... A taskId that resolves to no record shows
 * 'missing task <id>' and doesn't fail the page."
 *
 * Read-only. The only write path is `opum tasks`, and this module has none.
 */
export interface PlannedTask {
  readonly id: string;
  /** The loaded record's title, or null when no record resolves. */
  readonly title: string | null;
  /** The loaded record's current status, or null when no record resolves. */
  readonly status: string | null;
  readonly missing: boolean;
}

export interface PlannedMilestone {
  readonly id: string;
  readonly title: string;
  /** Exactly as stored: no normalised vocabulary. */
  readonly status: string;
  readonly description: string | null;
  /** In the order `taskIds` stores them. */
  readonly tasks: readonly PlannedTask[];
}

export interface LoadedPlanner {
  readonly milestones: readonly PlannedMilestone[];
}

export interface LoadPlannerOptions {
  /** Test seam; defaults to node:fs/promises. */
  readonly fs?: DecisionFileSystem;
}

function planTasks(
  milestone: MilestoneRecord,
  byId: ReadonlyMap<string, LoadedRecord>,
): readonly PlannedTask[] {
  return milestone.taskIds.map((id) => {
    const loaded = byId.get(id);
    if (loaded === undefined) {
      return { id, title: null, status: null, missing: true };
    }
    return {
      id,
      title: loaded.task.title,
      status: loaded.task.status,
      missing: false,
    };
  });
}

/**
 * Reads planning.json `.milestones[]` and resolves each taskId against the
 * already-loaded records. An absent planning.json is an empty list; a PRESENT
 * file without its required `milestones` key fails closed naming the key, and
 * a malformed entry fails closed naming the file, as the Decisions tab does.
 */
export async function loadPlanner(
  root: string,
  dataDirectory: string,
  records: readonly LoadedRecord[],
  options: LoadPlannerOptions = {},
): Promise<LoadedPlanner> {
  const fs = options.fs ?? planningFileSystem;
  const document = await readPlanningDocument(root, dataDirectory, fs);
  if (document === null) return { milestones: [] };
  const { file, value } = document;
  const raw = value.milestones;
  if (raw === undefined) {
    // RULING B for this family: a PRESENT planning.json without its required
    // milestones key is malformed; only an absent file is the empty family.
    throw new TrackerRecordError(
      file,
      'planning.json is missing the required "milestones" key',
    );
  }
  if (!Array.isArray(raw)) {
    throw new TrackerRecordError(
      file,
      "planning.json milestones is not an array",
    );
  }
  const milestones = raw.map((entry, index) => {
    const parsed = milestoneRecordSchema.safeParse(entry);
    if (!parsed.success) {
      throw new TrackerRecordError(
        file,
        `planning.json milestones[${index}] does not match the known milestone schema: ${parsed.error.issues
          .map(
            (issue) => `${issue.path.join(".") || "<root>"} ${issue.message}`,
          )
          .join("; ")}`,
      );
    }
    return parsed.data;
  });
  assertUniqueById(
    milestones,
    "milestone",
    (milestone) => milestone.id,
    () => file,
    file,
  );

  const byId = new Map(records.map((record) => [record.task.id, record]));
  return {
    milestones: milestones.map((milestone) => ({
      id: milestone.id,
      title: milestone.title,
      status: milestone.status,
      description: milestone.description ?? null,
      tasks: planTasks(milestone, byId),
    })),
  };
}
