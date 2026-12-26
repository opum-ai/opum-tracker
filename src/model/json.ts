/**
 * model/json.ts — what `--json` prints, built from the answers. Every key and
 * its order are those of 1.0.0.
 */
import {
  type Answers,
  criteriaProgress,
  type CriteriaProgress,
  inFileOrder,
  type MilestoneRow,
  type RecordRow,
  type TaskLocation,
  taskLocation,
  type TaskRow,
} from "./records.ts";

export type RecordsKind = "new" | "legacy" | "both" | "none";

export interface ReleaseFacts {
  readonly tag: string | null;
  readonly tagVersion: string | null;
  readonly commit: string | null;
  readonly taggedAt: string | null;
  readonly packageVersion: string | null;
  readonly packageVersionUnreadable: boolean;
  readonly candidate: string | null;
}

/** What doesn't come from a record: settings, folders and Git. */
export interface Facts {
  readonly repository: string;
  readonly kind: RecordsKind;
  readonly dataDirectory: string;
  readonly release: ReleaseFacts;
}

export interface TrackerJson {
  readonly repository: string;
  readonly kind: RecordsKind;
  readonly dataDirectory: string;
  readonly overview: {
    readonly repository: string;
    readonly kind: RecordsKind;
    readonly dataDirectory: string;
    readonly conflict: boolean;
    readonly counts: {
      readonly total: number;
      readonly open: number;
      readonly toDo: number;
      readonly inProgress: number;
      readonly done: number;
      readonly other: number;
    };
    readonly criteria: CriteriaProgress;
    readonly recent: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly status: string;
      readonly updatedAt: string | null;
    }>;
    readonly labels: ReadonlyArray<{
      readonly label: string;
      readonly count: number;
    }>;
  };
  readonly issues: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly labels: readonly string[];
    readonly criteria: CriteriaProgress;
    readonly updatedAt: string | null;
    readonly updatedDate: string | null;
    readonly location: TaskLocation;
    readonly terminal: boolean;
    readonly security: boolean;
  }>;
  readonly release: ReleaseFacts;
  readonly decisions: {
    readonly decisions: readonly RecordRow[];
    readonly openQuestions: readonly RecordRow[];
    readonly toDos: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly status: string;
      readonly priority: string | null;
      readonly type: string | null;
    }>;
  };
  readonly planner: {
    readonly milestones: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly status: string;
      readonly description: string | null;
      readonly tasks: ReadonlyArray<{
        readonly id: string;
        readonly title: string | null;
        readonly status: string | null;
        readonly missing: boolean;
      }>;
    }>;
  };
}

function isTerminal(status: string): boolean {
  return status === "Done" || status === "Closed" || status === "Cancelled";
}

function bucket(status: string): "toDo" | "inProgress" | "done" | "other" {
  if (status === "To Do") return "toDo";
  if (status === "In Progress" || status === "Paused") return "inProgress";
  if (status === "Done" || status === "Closed") return "done";
  return "other";
}

function newestFirst(a: TaskRow, b: TaskRow): number {
  // A missing time sorts last: "" is below any ISO timestamp.
  return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

function overview(
  tasks: readonly TaskRow[],
  facts: Facts,
): TrackerJson["overview"] {
  const counts = {
    total: 0,
    open: 0,
    toDo: 0,
    inProgress: 0,
    done: 0,
    other: 0,
  };
  const criteria = { done: 0, total: 0 };
  const labels = new Map<string, number>();
  for (const task of tasks) {
    counts.total += 1;
    if (!isTerminal(task.status)) counts.open += 1;
    counts[bucket(task.status)] += 1;
    const progress = criteriaProgress(task);
    criteria.done += progress.done;
    criteria.total += progress.total;
    for (const label of task.labels)
      labels.set(label, (labels.get(label) ?? 0) + 1);
  }
  return {
    repository: facts.repository,
    kind: facts.kind,
    dataDirectory: facts.dataDirectory,
    conflict: facts.kind === "both",
    counts,
    criteria,
    recent: [...tasks]
      .sort(newestFirst)
      .slice(0, 10)
      .map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        updatedAt: task.updatedAt,
      })),
    labels: [...labels]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
}

function issues(tasks: readonly TaskRow[]): TrackerJson["issues"] {
  return [...tasks]
    .sort(
      (a, b) =>
        Number(isTerminal(a.status)) - Number(isTerminal(b.status)) ||
        newestFirst(a, b),
    )
    .map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      labels: task.labels,
      criteria: criteriaProgress(task),
      updatedAt: task.updatedAt,
      updatedDate: task.updatedAt?.slice(0, 10) ?? null,
      location: taskLocation(task),
      terminal: isTerminal(task.status),
      security:
        task.labels.includes("security") || task.labels.includes("consent"),
    }));
}

function toDos(tasks: readonly TaskRow[]): TrackerJson["decisions"]["toDos"] {
  return tasks
    .filter((task) => task.status === "To Do" || task.status === "Paused")
    .sort(
      (a, b) =>
        Number(a.status !== "To Do") - Number(b.status !== "To Do") ||
        newestFirst(a, b) ||
        a.id.localeCompare(b.id),
    )
    .map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      type: task.type,
    }));
}

function milestones(
  rows: readonly MilestoneRow[],
  tasks: readonly TaskRow[],
): TrackerJson["planner"]["milestones"] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return rows.map((milestone) => ({
    id: milestone.id,
    title: milestone.title,
    status: milestone.status,
    description: milestone.description ?? null,
    tasks: milestone.taskIds.map((id) => {
      const task = byId.get(id);
      return {
        id,
        title: task?.title ?? null,
        status: task?.status ?? null,
        missing: task === undefined,
      };
    }),
  }));
}

export function buildJson(answers: Answers, facts: Facts): TrackerJson {
  const tasks = inFileOrder(answers.tasks);
  return {
    repository: facts.repository,
    kind: facts.kind,
    dataDirectory: facts.dataDirectory,
    overview: overview(tasks, facts),
    issues: issues(tasks),
    release: facts.release,
    decisions: {
      decisions: answers.decisions,
      openQuestions: answers.questions.filter(
        (question) => question.status === "open",
      ),
      toDos: toDos(tasks),
    },
    planner: { milestones: milestones(answers.milestones, tasks) },
  };
}
