/**
 * model/records.ts — the shapes the answers of the commands have once they are
 * checked (src/data/answers.ts), and the small facts every view is built from.
 * Types and pure functions only: src/model imports nothing outside itself.
 */
export type TaskLocation = "tasks" | "completed" | "archive/tasks";

export interface TaskRow {
  readonly id: string;
  /** Other names the task answers to in `dependencies`. */
  readonly aliases?: readonly string[];
  readonly title: string;
  readonly status: string;
  readonly labels: readonly string[];
  readonly acceptanceCriteria: ReadonlyArray<
    string | { readonly checked: boolean }
  >;
  readonly updatedAt: string | null;
  readonly priority: string | null;
  readonly type: string | null;
  readonly assignees: readonly string[] | null;
  readonly ordinal: number | null;
  readonly milestoneId: string | null;
  readonly dependencies: readonly string[];
  /** The record's file, relative to the project. */
  readonly path: string;
}

/** A record shown as it is: the fields Tracker knows, and any other the answer
 * carried. A field the answer did not carry is not invented. */
export interface RecordRow {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly [field: string]: unknown;
}

export interface MilestoneRow extends RecordRow {
  readonly description?: string | undefined;
  readonly taskIds: readonly string[];
  readonly archived?: boolean | undefined;
}

export interface DraftRow {
  readonly id: string;
  readonly title: string;
}

/** Which tasks are ready, as Opum Tasks said it, or why it gave no list. */
export type ReadyAnswer =
  | { readonly ok: true; readonly ids: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** The answers of one round. */
export interface Answers {
  readonly tasks: readonly TaskRow[];
  readonly ready: ReadyAnswer;
  readonly questions: readonly RecordRow[];
  readonly decisions: readonly RecordRow[];
  readonly milestones: readonly MilestoneRow[];
  readonly drafts: readonly DraftRow[];
}

export interface CriteriaProgress {
  readonly done: number;
  readonly total: number;
}

/** The pattern a task's `path` has: the data folder, where in it, the file. */
export const TASK_PATH_PATTERN =
  /^(?:\.opum[\\/]tasks|\.quest)[\\/](tasks|completed|archive[\\/]tasks)[\\/]([^\\/]+\.json)$/;

const LOCATION_ORDER: readonly TaskLocation[] = [
  "tasks",
  "completed",
  "archive/tasks",
];

export function taskLocation(task: TaskRow): TaskLocation {
  const folder = TASK_PATH_PATTERN.exec(task.path)?.[1]?.replace("\\", "/");
  const location = LOCATION_ORDER.find((candidate) => candidate === folder);
  if (location === undefined)
    throw new Error(`${task.id} has a path Tracker does not know`);
  return location;
}

function fileName(task: TaskRow): string {
  return TASK_PATH_PATTERN.exec(task.path)?.[2] ?? "";
}

/**
 * Tasks by where they are kept, then by file name. The commands sort by id;
 * every list that is then sorted by time keeps this order between equal times.
 */
export function inFileOrder(tasks: readonly TaskRow[]): readonly TaskRow[] {
  return [...tasks].sort((a, b) => {
    const byLocation =
      LOCATION_ORDER.indexOf(taskLocation(a)) -
      LOCATION_ORDER.indexOf(taskLocation(b));
    if (byLocation !== 0) return byLocation;
    const left = fileName(a);
    const right = fileName(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/** Checked over all acceptance criteria; a bare text never counts as done. */
export function criteriaProgress(task: TaskRow): CriteriaProgress {
  let done = 0;
  for (const item of task.acceptanceCriteria) {
    if (typeof item !== "string" && item.checked) done += 1;
  }
  return { done, total: task.acceptanceCriteria.length };
}
