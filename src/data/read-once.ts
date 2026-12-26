/**
 * data/read-once.ts — one round of questions: the answers, or one sentence that
 * says what is wrong. Nothing here reads a record; it only looks at which
 * folders exist.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";

import { resolveDataDirectory } from "../adapters/data-directory.ts";
import { TAG_FORMAT } from "../application/current-release.ts";
import {
  activeDataDirectory,
  type DataDirectoryKind,
} from "../domain/data-directory.ts";
import type { Answers } from "../model/records.ts";
import { removeAddresses } from "./addresses.ts";
import { type AnswerKind, checkAnswer, cut, TASK_FIELDS } from "./answers.ts";
import { COMMANDS, type Question } from "./commands.ts";
import { type FolderSource, folderSource } from "./project-folder.ts";
import type { Answer, Runner } from "./run-command.ts";
import {
  findProgram,
  isRefusedProgram,
  type StartEnvironment,
  startRuleProject,
} from "./start-program.ts";

export const SENTENCES = {
  notInstalled:
    "Opum Tasks isn't installed. Install it: npm install -g @opum-ai/tasks",
  onlyInProject:
    "Opum Tasks is only installed inside this project. Install it for your computer: npm install -g @opum-ai/tasks",
  tooOld:
    "This version of Opum Tasks is too old for this project. Update it: npm install -g @opum-ai/tasks",
  noGit:
    "Tracker can't find Git. Opum Tasks needs it. Install Git, or add it to PATH.",
  notAGitProject:
    "This folder isn't in a Git project. Opum Tasks needs one: run git init, then opum-tasks init",
  notSetUp:
    "Opum Tasks isn't set up in this project. Set it up: opum-tasks init",
  invalidRecord: "Opum Tasks reports an invalid record.",
  timedOut: "Opum Tasks didn't answer within 10 seconds.",
  gitTimedOut: "Git didn't answer within 10 seconds.",
  unfinished: "Opum Tasks stopped before it finished.",
  noDisk:
    "Tracker can't read this project: the disk didn't answer within 25 seconds.",
} as const;

/** A command ran into its time limit: an error that needs no second look. */
export function isTimeLimit(sentence: string): boolean {
  return sentence === SENTENCES.timedOut || sentence === SENTENCES.gitTimedOut;
}

export type ReadResult =
  | {
      readonly ok: true;
      /** The folder Git names, as the start folder spells it if it is that. */
      readonly root: string;
      readonly kind: DataDirectoryKind;
      readonly dataDirectory: string;
      readonly answers: Answers;
      /** The newest tag as Git listed it; empty without one. */
      readonly tagOutput: string;
      readonly warnings: readonly string[];
    }
  | { readonly ok: false; readonly sentence: string };

export interface ReadOptions {
  /** The environment the runner was given, for looking up programs. */
  readonly env?: StartEnvironment;
  /** Aborting ends the commands of this round; the round then rejects. */
  readonly signal?: AbortSignal;
  /** Told of each command asked; what it returns is called at its answer.
   * While none is out, the round waits for the disk. */
  readonly asking?: Asking;
  /** Shared with the looks at the file times; without it Git is asked here. */
  readonly folders?: FolderSource;
}

export type Asking = () => () => void;

class Problem extends Error {}

/**
 * The `message` of an error Opum Tasks answered, on one line, without the
 * address of a remote, and cut; null without one. Nothing else of the error output is ever shown: it can hold
 * text from Git.
 */
function messageOf(stderr: string): string | null {
  try {
    const parsed = JSON.parse(stderr) as { message?: unknown } | null;
    if (typeof parsed?.message !== "string") return null;
    // Removed before the cut, which could leave half an address.
    const line = cut(removeAddresses(parsed.message).trim());
    return line === "" ? null : line;
  } catch {
    return null;
  }
}

/** The answer's text, or the sentence for why there is none. */
function taskOutput(answer: Answer): string {
  switch (answer.kind) {
    case "ok":
      return answer.stdout;
    case "missing":
      throw new Problem(SENTENCES.notInstalled);
    case "only-in-project":
      throw new Problem(SENTENCES.onlyInProject);
    case "refused":
      throw new Problem(answer.reason);
    case "timed-out":
      throw new Problem(SENTENCES.timedOut);
    case "failed": {
      if (answer.stderr.includes("No Git repository"))
        throw new Problem(SENTENCES.notAGitProject);
      if (answer.stderr.includes("Workspace is not initialized"))
        throw new Problem(SENTENCES.notSetUp);
      // 6 is what Opum Tasks ends with when a record is not valid.
      if (answer.exitCode === 6) throw new Problem(SENTENCES.invalidRecord);
      if (answer.exitCode === null) throw new Problem(SENTENCES.unfinished);
      const message = messageOf(answer.stderr);
      throw new Problem(
        `Opum Tasks stopped with an error (exit ${answer.exitCode})${message === null ? "" : `: ${message}`}`,
      );
    }
  }
}

function checked<K extends AnswerKind>(kind: K, answer: Answer) {
  const result = checkAnswer(kind, taskOutput(answer));
  if (!result.ok)
    throw new Problem(
      `Tracker can't read what Opum Tasks answered for ${kind === "ready" ? "the ready list" : kind}: ${removeAddresses(result.errors[0] ?? "no reason")}`,
    );
  return result.data;
}

const NO_ANSWERS: Answers = {
  tasks: [],
  ready: { ok: true, ids: [] },
  questions: [],
  decisions: [],
  milestones: [],
  drafts: [],
};

export interface TagRead {
  /** The newest tag as Git listed it; empty without one. */
  readonly output: string;
  /** One line for stderr, without any text from Git. */
  readonly warning: string | null;
  readonly problem: "refused" | "no-git" | null;
  /** Why nothing was started, when refused. */
  readonly reason: string;
}

/** The newest tag of the repository in `root`, asked through the runner. */
export async function readTags(
  root: string,
  runner: Runner,
  signal?: AbortSignal,
): Promise<TagRead> {
  const none = { output: "", warning: null, problem: null, reason: "" };
  const answer = await runner.ask(COMMANDS.releaseTag(TAG_FORMAT), signal);
  if (answer.kind === "refused")
    return { ...none, problem: "refused", reason: answer.reason };
  if (answer.kind === "missing" || answer.kind === "only-in-project")
    return {
      ...none,
      problem: "no-git",
      warning: "Warning: could not run git; showing no release recorded.",
    };
  // Only the repository's own tags: never those of a folder above.
  const hasGit = await stat(join(root, ".git")).then(
    () => true,
    () => false,
  );
  if (!hasGit)
    return {
      ...none,
      warning: `Warning: ${root} is not the root of a git repository; showing no release recorded.`,
    };
  if (answer.kind === "ok") return { ...none, output: answer.stdout };
  return {
    ...none,
    warning: "Warning: git for-each-ref failed; showing no release recorded.",
  };
}

export async function readOnce(
  startFolder: string,
  runner: Runner,
  options: ReadOptions = {},
): Promise<ReadResult> {
  try {
    return await round(startFolder, runner, options);
  } catch (error) {
    if (error instanceof Problem) return { ok: false, sentence: error.message };
    throw error;
  }
}

async function round(
  startFolder: string,
  runner: Runner,
  options: ReadOptions,
): Promise<ReadResult> {
  const { signal } = options;
  const counted: Runner = {
    ask: (question, given) => {
      const answered = options.asking?.();
      return runner.ask(question, given).finally(() => answered?.());
    },
    stop: () => runner.stop(),
  };
  // The one folder of this round: everything below takes it from here.
  const folders = options.folders ?? folderSource(startFolder);
  const project = await folders.forRound(counted, signal);
  if (project.problem === "refused") throw new Problem(project.reason);
  if (project.problem === "no-git") throw new Problem(SENTENCES.noGit);
  if (project.problem === "timed-out") throw new Problem(SENTENCES.gitTimedOut);
  if (project.problem === "no-project")
    throw new Problem(SENTENCES.notAGitProject);
  const { root } = project;
  const kind = await resolveDataDirectory(root);
  const dataDirectory = activeDataDirectory(kind);
  const warnings: string[] = [];
  const found = { ok: true, root, kind, dataDirectory, warnings } as const;

  /** The newest tag; a failure to list is only a warning. */
  const tags = async (): Promise<string> => {
    const read = await readTags(root, counted, signal);
    if (read.problem === "refused") throw new Problem(read.reason);
    if (read.problem === "no-git") throw new Problem(SENTENCES.noGit);
    if (read.warning !== null) warnings.push(read.warning);
    return read.output;
  };

  // No records folder at all: nothing to ask Opum Tasks.
  if (kind === "none")
    return { ...found, answers: NO_ANSWERS, tagOutput: await tags() };

  // quest doesn't read .opum/tasks/: it would answer from somewhere else.
  const lookup = {
    project: await startRuleProject(startFolder),
    startFolder,
    env: options.env ?? process.env,
  };
  const onlyQuest =
    kind !== "legacy" &&
    (await findProgram("opum-tasks", lookup)) === null &&
    (await findProgram("quest", lookup)) !== null;
  const refused = onlyQuest && (await isRefusedProgram("opum-tasks", lookup));

  const tagOutput = await tags();
  if (refused) throw new Problem(SENTENCES.onlyInProject);

  const ask = (question: Question) => counted.ask(question, signal);
  if (onlyQuest) {
    // Too old is said only of a program that did run. Its answer is not used.
    const answer = await ask(COMMANDS.taskList(TASK_FIELDS));
    if (
      answer.kind === "ok" ||
      (answer.kind === "failed" && answer.exitCode !== null)
    )
      throw new Problem(SENTENCES.tooOld);
    taskOutput(answer);
  }
  const [tasks, ready, questions, decisions, milestones, drafts] =
    await Promise.all([
      ask(COMMANDS.taskList(TASK_FIELDS)),
      ask(COMMANDS.readyTasks()),
      ask(COMMANDS.questionList()),
      ask(COMMANDS.decisionList()),
      ask(COMMANDS.milestoneList()),
      ask(COMMANDS.draftList()),
    ]);

  const answers: Answers = {
    tasks: checked("tasks", tasks),
    questions: checked("questions", questions),
    decisions: checked("decisions", decisions),
    milestones: checked("milestones", milestones),
    drafts: checked("drafts", drafts),
    // With everything else read, Opum Tasks may still give no ready list: a
    // loop, or a task that waits for one that doesn't exist.
    ready:
      ready.kind === "failed" && ready.exitCode === 6
        ? { ok: false, reason: messageOf(ready.stderr) ?? "" }
        : { ok: true, ids: checked("ready", ready).map((task) => task.id) },
  };
  return { ...found, answers, tagOutput };
}
