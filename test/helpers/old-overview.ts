import type { DataDirectoryKind } from "../../src/domain/data-directory.ts";
import type { TaskRecord } from "../../src/domain/task-record.ts";
import type { LoadedRecord, LoadedTracker } from "./old-load-tracker.ts";

/**
 * The single definition of "this task is finished with" used by the page.
 * Cancelled is terminal but is not shown as Done (it did not ship).
 */
export const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "Done",
  "Closed",
  "Cancelled",
]);

export function isTerminalStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

export type StatusBucket = "toDo" | "inProgress" | "done" | "other";

/** The tile a status belongs to (OTRK-3 criteria 3). */
export function statusBucket(status: string): StatusBucket {
  if (status === "To Do") return "toDo";
  if (status === "In Progress" || status === "Paused") return "inProgress";
  if (status === "Done" || status === "Closed") return "done";
  return "other";
}

export interface StatusCounts {
  readonly total: number;
  readonly open: number;
  readonly toDo: number;
  readonly inProgress: number;
  readonly done: number;
  readonly other: number;
}

export function statusCounts(records: readonly LoadedRecord[]): StatusCounts {
  const counts = {
    total: 0,
    open: 0,
    toDo: 0,
    inProgress: 0,
    done: 0,
    other: 0,
  };
  for (const { task } of records) {
    counts.total += 1;
    if (!isTerminalStatus(task.status)) counts.open += 1;
    counts[statusBucket(task.status)] += 1;
  }
  return counts;
}

export interface CriteriaProgress {
  readonly done: number;
  readonly total: number;
}

/**
 * Checked/total over `acceptanceCriteria[]`. A bare-string entry counts toward
 * the total but never toward done; only an object entry with `checked: true`
 * counts as done (OTRK-3 criterion 4).
 */
export function criteriaProgress(task: TaskRecord): CriteriaProgress {
  let done = 0;
  let total = 0;
  for (const item of task.acceptanceCriteria) {
    total += 1;
    if (typeof item !== "string" && item.checked) done += 1;
  }
  return { done, total };
}

export interface LabelCount {
  readonly label: string;
  readonly count: number;
}

export interface RecentRecord {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: string | null;
}

export interface OverviewModel {
  readonly repository: string;
  readonly kind: DataDirectoryKind;
  readonly dataDirectory: string;
  readonly conflict: boolean;
  readonly counts: StatusCounts;
  readonly criteria: CriteriaProgress;
  readonly recent: readonly RecentRecord[];
  readonly labels: readonly LabelCount[];
}

function byUpdatedDesc(a: LoadedRecord, b: LoadedRecord): number {
  // A missing updatedAt sorts last: "" is below any ISO timestamp.
  return (b.task.updatedAt ?? "").localeCompare(a.task.updatedAt ?? "");
}

/**
 * The Overview model: one repository's task records only. No decisions,
 * milestones, planner, performance or cross-repository content (criterion 7).
 */
export function buildOverview(
  loaded: LoadedTracker,
  repository: string,
): OverviewModel {
  const records = loaded.records;

  const criteria = records.reduce<CriteriaProgress>(
    (acc, { task }) => {
      const progress = criteriaProgress(task);
      return {
        done: acc.done + progress.done,
        total: acc.total + progress.total,
      };
    },
    { done: 0, total: 0 },
  );

  const recent = [...records]
    .sort(byUpdatedDesc)
    .slice(0, 10)
    .map(({ task }) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      updatedAt: task.updatedAt ?? null,
    }));

  const labelCounts = new Map<string, number>();
  for (const { task } of records) {
    for (const label of task.labels) {
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    }
  }
  const labels = [...labelCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    repository,
    kind: loaded.kind,
    dataDirectory: loaded.dataDirectory,
    conflict: loaded.kind === "both",
    counts: statusCounts(records),
    criteria,
    recent,
    labels,
  };
}
