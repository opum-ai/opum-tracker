import type { TaskRecord } from "../domain/task-record.ts";
import type { LoadedRecord, TaskLocation } from "./load-tracker.ts";
import {
  criteriaProgress,
  type CriteriaProgress,
  isTerminalStatus,
} from "./overview.ts";

export type StatusFilter = "open" | "To Do" | "In Progress" | "Done" | "all";

export interface IssueRow {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly labels: readonly string[];
  readonly criteria: CriteriaProgress;
  readonly updatedAt: string | null;
  /** The date part the table shows. */
  readonly updatedDate: string | null;
  readonly location: TaskLocation;
  readonly terminal: boolean;
  readonly security: boolean;
}

export function isSecurityLabel(labels: readonly string[]): boolean {
  return labels.includes("security") || labels.includes("consent");
}

/** The status filter's token for a raw status. */
export function statusToken(
  status: string,
): "todo" | "inprogress" | "done" | "other" {
  if (status === "To Do") return "todo";
  if (status === "In Progress" || status === "Paused") return "inprogress";
  if (status === "Done" || status === "Closed") return "done";
  return "other";
}

function datePart(updatedAt: string | undefined): string | null {
  return updatedAt === undefined ? null : updatedAt.slice(0, 10);
}

/**
 * One row per loaded record, non-terminal first and then newest first
 * (OTRK-3 criteria 8 and 11).
 */
export function buildIssueRows(
  records: readonly LoadedRecord[],
): readonly IssueRow[] {
  return records
    .map(({ task, location }) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      labels: task.labels,
      criteria: criteriaProgress(task),
      updatedAt: task.updatedAt ?? null,
      updatedDate: datePart(task.updatedAt),
      location,
      terminal: isTerminalStatus(task.status),
      security: isSecurityLabel(task.labels),
    }))
    .sort(
      (a, b) =>
        Number(a.terminal) - Number(b.terminal) ||
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    );
}

/** The search box: case-insensitive over id, title and labels (criterion 10). */
export function matchesSearch(row: IssueRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return (
    row.id.toLowerCase().includes(needle) ||
    row.title.toLowerCase().includes(needle) ||
    row.labels.some((label) => label.toLowerCase().includes(needle))
  );
}

export function matchesStatusFilter(
  row: IssueRow,
  filter: StatusFilter,
): boolean {
  switch (filter) {
    case "open":
      return !row.terminal;
    case "To Do":
      return row.status === "To Do";
    case "In Progress":
      return row.status === "In Progress" || row.status === "Paused";
    case "Done":
      return row.status === "Done" || row.status === "Closed";
    case "all":
      return true;
  }
}

/** What the row's `data-search` attribute carries: the lower-cased haystack. */
export function searchHaystack(row: IssueRow): string {
  return [row.id, row.title, ...row.labels].join(" ").toLowerCase();
}

/** Labels shown as chips: at most three, with the security marker separate. */
export function visibleLabels(row: IssueRow): readonly string[] {
  return row.labels
    .filter((label) => label !== "security" && label !== "consent")
    .slice(0, 3);
}

/** Exported for tests that build a row without going through the loader. */
export function issueRowFromTask(
  task: TaskRecord,
  location: TaskLocation,
): IssueRow {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    labels: task.labels,
    criteria: criteriaProgress(task),
    updatedAt: task.updatedAt ?? null,
    updatedDate: datePart(task.updatedAt),
    location,
    terminal: isTerminalStatus(task.status),
    security: isSecurityLabel(task.labels),
  };
}
