/**
 * data/commands.ts — the fixed list of questions the tracker can ask. Exactly
 * the commands of design section 3, one function each. Nothing outside this
 * list can be started: a Question is branded, and only the factory here can
 * build one, so no caller can hand the runner an argv of its own. A record id
 * must match the tracker's id pattern before a question is built; words from a
 * user (a search text, nothing else) come only after `--`. Every Git question
 * carries `--no-optional-locks`, so a read never rewrites the index.
 *
 * The list is frozen. The task and context commands answer JSON (`--json`);
 * git answers its own text. The exact flags for the docs commands are
 * verified in step 4 against the installed Opum Context, and the Git-view
 * commands get their flags in step 5; until then they carry the bare reading
 * form of design section 3.
 */

export type QuestionKind = "tasks" | "context" | "git";

const questionBrand: unique symbol = Symbol("opum-tracker question");

/** One question the runner may ask: the kind picks the program, the id names
 * the question, the args are passed separately and never through a shell. */
export interface Question {
  readonly kind: QuestionKind;
  readonly id: string;
  readonly args: readonly string[];
  readonly [questionBrand]: true;
}

function question(
  kind: QuestionKind,
  id: string,
  args: readonly string[],
): Question {
  const built: Question = {
    kind,
    id,
    args: Object.freeze([...args]),
    [questionBrand]: true,
  };
  return Object.freeze(built);
}

function taskList(fields: readonly string[]): Question {
  return question("tasks", "taskList-1", [
    "task",
    "list",
    "--include-archived",
    "--fields",
    fields.join(","),
    "--json",
  ]);
}

function readyTasks(): Question {
  return question("tasks", "readyList-1", [
    "task",
    "list",
    "--ready",
    "--fields",
    "id",
    "--json",
  ]);
}

function questionList(): Question {
  return question("tasks", "questionList-1", ["question", "list", "--json"]);
}

function decisionList(): Question {
  return question("tasks", "decisionList-1", ["decision", "list", "--json"]);
}

function milestoneList(): Question {
  // Without --include-archived, archived milestones vanish from the Planner
  // (design section 3).
  return question("tasks", "milestoneList-1", [
    "milestone",
    "list",
    "--include-archived",
    "--json",
  ]);
}

function draftList(): Question {
  return question("tasks", "draftList-1", ["draft", "list", "--json"]);
}

/** A record id: letters and digits, one hyphen, a number without a leading
 * zero (the pattern of src/domain/task-record.ts). */
const RECORD_ID = /^[A-Za-z][A-Za-z0-9]*-[1-9][0-9]*$/;

function taskView(id: string): Question {
  if (!RECORD_ID.test(id)) {
    throw new Error(
      `${JSON.stringify(id)} is not a task id. An id is a name, a hyphen and a number, such as ABC-12.`,
    );
  }
  return question("tasks", "taskView-1", ["task", "view", id, "--json"]);
}

function contextExport(): Question {
  return question("context", "docsExport-1", ["export", "--json"]);
}

function contextCheck(): Question {
  return question("context", "docsCheck-1", ["check", "--json"]);
}

function contextQuery(words: string): Question {
  // The words come after `--`, so a search can never become an option.
  return question("context", "docsQuery-1", ["query", "--json", "--", words]);
}

function contextGraph(): Question {
  return question("context", "docsGraph-1", ["graph", "--json"]);
}

function gitQuestion(id: string, args: readonly string[]): Question {
  return question("git", id, ["--no-optional-locks", ...args]);
}

function releaseTag(format: string): Question {
  return gitQuestion("releaseTag-1", [
    "for-each-ref",
    "--count=1",
    "--sort=-creatordate",
    `--format=${format}`,
    "refs/tags",
  ]);
}

/** The folder of the project, asked as Opum Tasks asks for it. */
function topLevel(): Question {
  return gitQuestion("topLevel-1", ["rev-parse", "--show-toplevel"]);
}

/** Every local branch and the commit it is at. */
function branchList(): Question {
  return gitQuestion("branchList-1", [
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    "refs/heads",
  ]);
}

function worktreeList(): Question {
  return gitQuestion("worktreeList-1", ["worktree", "list"]);
}

function commitLog(): Question {
  return gitQuestion("commitLog-1", ["log"]);
}

function worktreeStatus(): Question {
  return gitQuestion("worktreeStatus-1", ["status"]);
}

function tagList(): Question {
  return gitQuestion("tagList-1", ["tag"]);
}

/** The fixed list: every question the tracker can ask, and no other. */
export const COMMANDS = Object.freeze({
  taskList,
  readyTasks,
  questionList,
  decisionList,
  milestoneList,
  draftList,
  taskView,
  contextExport,
  contextCheck,
  contextQuery,
  contextGraph,
  releaseTag,
  topLevel,
  branchList,
  worktreeList,
  commitLog,
  worktreeStatus,
  tagList,
});
