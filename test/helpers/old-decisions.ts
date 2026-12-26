import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { TrackerRecordError } from "../../src/adapters/records/codec.ts";
import {
  type DecisionRecord,
  decisionRecordSchema,
} from "../../src/domain/decision-record.ts";
import {
  QUESTION_FILE_PATTERN,
  type QuestionRecord,
  questionRecordSchema,
  questionSequence,
} from "../../src/domain/question-record.ts";
import {
  checkRecordVersion,
  UnknownRecordVersionError,
} from "../../src/domain/record-version.ts";
import { decodeRecordBytes } from "./old-codec.ts";
import type { LoadedRecord } from "./old-load-tracker.ts";

/**
 * OTRK-4, ruling 2 (opum-doc on the operator's behalf, 2026-12-11):
 * "Read each family independently, by presence, under .opum/tasks/, falling
 * back to .quest/ during the alias window: decisions: planning.json
 * .decisions[]; open questions: questions/Q-*.json with status 'open'; to-dos:
 * task records at To Do or Paused. ... The operator's machine-local
 * ~/.opum-operator/todos.json is OUT of v1."
 *
 * This is the read-model extension for the two file families OTRK-2 did not
 * load; OTRK-2's loader is untouched. Every family is read only, and an absent
 * family is a valid empty family, not an error.
 */
export interface ToDoItem {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly priority: string | null;
  readonly type: string | null;
}

export interface LoadedDecisions {
  readonly decisions: readonly DecisionRecord[];
  readonly openQuestions: readonly QuestionRecord[];
  readonly toDos: readonly ToDoItem[];
}

interface QuestionFile {
  readonly question: QuestionRecord;
  readonly file: string;
}

/** The two filesystem calls the loader makes. Injectable for tests only. */
export interface DecisionFileSystem {
  readdir(directory: string): Promise<readonly string[]>;
  readFile(file: string): Promise<Uint8Array>;
}

const nodeFileSystem: DecisionFileSystem = {
  readdir: (directory) => readdir(directory),
  readFile: (file) => readFile(file),
};

/** The node-backed seam, shared with the Planner loader. */
export const planningFileSystem: DecisionFileSystem = nodeFileSystem;

export interface PlanningDocument {
  readonly file: string;
  /** The planning.json top level, already decoded and version-checked. */
  readonly value: Record<string, unknown>;
}

/**
 * The planning.json envelope the Decisions and Planner loaders share: one
 * decode, one version check, one malformed-file rule. Null when absent.
 */
export async function readPlanningDocument(
  root: string,
  dataDirectory: string,
  fs: DecisionFileSystem,
): Promise<PlanningDocument | null> {
  const file = join(root, dataDirectory, "planning.json");
  let bytes: Uint8Array;
  try {
    bytes = await fs.readFile(file);
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
  const value = decodeRecordBytes(bytes, file);
  checkVersion(value, file);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TrackerRecordError(
      file,
      "planning.json does not contain a JSON object",
    );
  }
  return { file, value: value as Record<string, unknown> };
}

export interface LoadDecisionsOptions {
  /** Test seam; defaults to node:fs/promises. */
  readonly fs?: DecisionFileSystem;
}

/**
 * Only ENOENT is "not there". A path that exists but is not a directory
 * (ENOTDIR) is a malformed workspace and surfaces, exactly as the task loader
 * surfaces it (N3).
 */
function notFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Fail closed on a declared version the tracker does not know, naming the file. */
function checkVersion(value: unknown, file: string): void {
  try {
    checkRecordVersion(value);
  } catch (error) {
    if (error instanceof UnknownRecordVersionError) {
      throw new TrackerRecordError(file, error.message, { cause: error });
    }
    throw error;
  }
}

function duplicateError(
  file: string,
  family: string,
  id: string,
  files: readonly string[],
): TrackerRecordError {
  return new TrackerRecordError(
    file,
    `duplicate ${family} id ${id} across ${files.join(", ")}`,
  );
}

export function assertUniqueById<T>(
  entries: readonly T[],
  family: string,
  idOf: (entry: T) => string,
  fileOf: (entry: T) => string,
  file: string,
): void {
  const seen = new Map<string, string[]>();
  for (const entry of entries) {
    const id = idOf(entry);
    const files = seen.get(id);
    if (files === undefined) seen.set(id, [fileOf(entry)]);
    else files.push(fileOf(entry));
  }
  for (const [id, files] of seen) {
    if (files.length > 1) throw duplicateError(file, family, id, files);
  }
}

async function readPlanning(
  root: string,
  dataDirectory: string,
  fs: DecisionFileSystem,
): Promise<readonly DecisionRecord[]> {
  const document = await readPlanningDocument(root, dataDirectory, fs);
  if (document === null) return [];
  const { file, value } = document;
  const raw = value.decisions;
  if (raw === undefined) {
    // RULING B: a PRESENT planning.json without its required decisions key is
    // malformed; only an ABSENT file is the empty family.
    throw new TrackerRecordError(
      file,
      'planning.json is missing the required "decisions" key',
    );
  }
  if (!Array.isArray(raw)) {
    throw new TrackerRecordError(
      file,
      "planning.json decisions is not an array",
    );
  }
  const decisions = raw.map((entry, index) => {
    const parsed = decisionRecordSchema.safeParse(entry);
    if (!parsed.success) {
      throw new TrackerRecordError(
        file,
        `planning.json decisions[${index}] does not match the known decision schema: ${parsed.error.issues
          .map(
            (issue) => `${issue.path.join(".") || "<root>"} ${issue.message}`,
          )
          .join("; ")}`,
      );
    }
    return parsed.data;
  });
  assertUniqueById(
    decisions,
    "decision",
    (decision) => decision.id,
    () => file,
    file,
  );
  return decisions;
}

async function readQuestions(
  root: string,
  dataDirectory: string,
  fs: DecisionFileSystem,
): Promise<readonly QuestionRecord[]> {
  const directory = join(root, dataDirectory, "questions");
  let names: readonly string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    // A missing questions/ directory is an empty family, not an error (AC2).
    if (notFound(error)) return [];
    throw error;
  }
  const idOf = (name: string): string => name.slice(0, -".json".length);
  const files = names
    .filter((name) => QUESTION_FILE_PATTERN.test(name))
    .sort(
      (left, right) =>
        questionSequence(idOf(left)) - questionSequence(idOf(right)),
    );

  const read: QuestionFile[] = [];
  for (const name of files) {
    const file = join(directory, name);
    let bytes: Uint8Array;
    try {
      bytes = await fs.readFile(file);
    } catch (error) {
      // A file that vanished between the listing and the read is skipped, as
      // the task loader skips a vanished record.
      if (notFound(error)) continue;
      throw error;
    }
    const value = decodeRecordBytes(bytes, file);
    checkVersion(value, file);
    const parsed = questionRecordSchema.safeParse(value);
    if (!parsed.success) {
      throw new TrackerRecordError(
        file,
        `question record does not match the known question schema: ${parsed.error.issues
          .map(
            (issue) => `${issue.path.join(".") || "<root>"} ${issue.message}`,
          )
          .join("; ")}`,
      );
    }
    read.push({ question: parsed.data, file });
  }
  assertUniqueById(
    read,
    "question",
    (entry) => entry.question.id,
    (entry) => entry.file,
    read[0]?.file ?? directory,
  );
  return read.map((entry) => entry.question);
}

function toDos(records: readonly LoadedRecord[]): readonly ToDoItem[] {
  return records
    .filter(({ task }) => task.status === "To Do" || task.status === "Paused")
    .map(({ task }) => ({ task }))
    .sort(
      (left, right) =>
        Number(left.task.status !== "To Do") -
          Number(right.task.status !== "To Do") ||
        (right.task.updatedAt ?? "").localeCompare(left.task.updatedAt ?? "") ||
        left.task.id.localeCompare(right.task.id),
    )
    .map(({ task }) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority ?? null,
      type: task.type ?? null,
    }));
}

/**
 * Reads the Decisions tab's three families independently: planning.json
 * `.decisions[]`, `questions/Q-*.json` at status `open`, and the already-loaded
 * task records at To Do or Paused. It never writes and never reads
 * `~/.opum-operator/todos.json` (AC5).
 */
export async function loadDecisions(
  root: string,
  dataDirectory: string,
  records: readonly LoadedRecord[],
  options: LoadDecisionsOptions = {},
): Promise<LoadedDecisions> {
  const fs = options.fs ?? nodeFileSystem;
  const [decisions, questions] = await Promise.all([
    readPlanning(root, dataDirectory, fs),
    readQuestions(root, dataDirectory, fs),
  ]);
  return {
    decisions,
    openQuestions: questions.filter((question) => question.status === "open"),
    toDos: toDos(records),
  };
}
