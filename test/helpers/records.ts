import type {
  LoadedRecord,
  TaskLocation,
} from "../../src/application/load-tracker.ts";
import type { TaskRecord } from "../../src/domain/task-record.ts";

/** A structurally complete task record with only the interesting fields set. */
export function task(
  overrides: Partial<TaskRecord> & { id: string },
): TaskRecord {
  const { id, ...rest } = overrides;
  return {
    id,
    aliases: [],
    title: `Task ${id}`,
    status: "To Do",
    acceptanceCriteria: [],
    definitionOfDone: [],
    plan: [],
    implementationNotes: [],
    comments: [],
    labels: [],
    documentation: [],
    dependencies: [],
    blockers: [],
    gates: [],
    gateEvents: [],
    ...rest,
  } as TaskRecord;
}

export function record(
  overrides: Partial<TaskRecord> & { id: string },
  location: TaskLocation = "tasks",
): LoadedRecord {
  const built = task(overrides);
  return { task: built, file: `/fixture/${built.id}.json`, location };
}
