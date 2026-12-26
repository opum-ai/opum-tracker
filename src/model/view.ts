/**
 * model/view.ts — from the answers of one round to what the page is given.
 * Acceptance criteria are only counted, so their texts never leave the server.
 */
import { findLoops, findMissingDependency } from "./loop.ts";
import {
  type Answers,
  criteriaProgress,
  type CriteriaProgress,
  type DraftRow,
  inFileOrder,
  type MilestoneRow,
  type RecordRow,
  type TaskLocation,
  taskLocation,
  type TaskRow,
} from "./records.ts";

export type ReadyView =
  | { readonly ids: readonly string[] }
  | { readonly loop: readonly (readonly string[])[] }
  | { readonly unavailable: string };

export interface ViewTask
  extends Omit<TaskRow, "acceptanceCriteria" | "aliases" | "path"> {
  readonly location: TaskLocation;
  readonly criteria: CriteriaProgress;
}

export interface View {
  readonly tasks: readonly ViewTask[];
  readonly ready: ReadyView;
  readonly questions: readonly RecordRow[];
  readonly decisions: readonly RecordRow[];
  readonly milestones: readonly MilestoneRow[];
  readonly drafts: readonly DraftRow[];
}

function readyView(answers: Answers): ReadyView {
  // With a loop there is no ready list, whatever else was answered.
  const loops = findLoops(answers.tasks);
  if (loops.length > 0) return { loop: loops };
  if (answers.ready.ok) return { ids: answers.ready.ids };
  const missing = findMissingDependency(answers.tasks);
  if (missing !== null) {
    return {
      unavailable: `${missing.task} waits for ${missing.missing}, which doesn't exist. Until that's fixed, Opum Tasks gives no ready list.`,
    };
  }
  const { reason } = answers.ready;
  return {
    unavailable:
      reason === ""
        ? "Opum Tasks gives no ready list."
        : `Opum Tasks gives no ready list: ${reason}`,
  };
}

export function buildView(answers: Answers): View {
  return {
    tasks: inFileOrder(answers.tasks).map((task) => {
      const {
        acceptanceCriteria: _texts,
        aliases: _aliases,
        path: _path,
        ...kept
      } = task;
      return {
        ...kept,
        location: taskLocation(task),
        criteria: criteriaProgress(task),
      };
    }),
    ready: readyView(answers),
    questions: answers.questions,
    decisions: answers.decisions,
    milestones: answers.milestones,
    drafts: answers.drafts,
  };
}
