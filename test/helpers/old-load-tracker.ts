import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { resolveDataDirectory } from "../../src/adapters/data-directory.ts";
import { TrackerRecordError } from "../../src/adapters/records/codec.ts";
import {
  activeDataDirectory,
  BOTH_PRESENT_READ_NOTICE,
  type DataDirectoryKind,
} from "../../src/domain/data-directory.ts";
import {
  checkRecordVersion,
  UnknownRecordVersionError,
} from "../../src/domain/record-version.ts";
import type { TaskRecord } from "../../src/domain/task-record.ts";
import { decodeRecordBytes, parseTaskRecord } from "./old-codec.ts";

/** Where records sit beneath the active data directory, in the order a reader
 * should see them. Mirrors opum-tasks' `TASK_LOCATIONS`. */
export const TASK_LOCATIONS = ["tasks", "completed", "archive/tasks"] as const;
export type TaskLocation = (typeof TASK_LOCATIONS)[number];

export interface LoadedRecord {
  readonly task: TaskRecord;
  /** Absolute path of the file read. */
  readonly file: string;
  readonly location: TaskLocation;
}

export interface LoadedTracker {
  readonly root: string;
  readonly kind: DataDirectoryKind;
  /** Repository-relative data directory, e.g. `.opum/tasks` or `.quest`. */
  readonly dataDirectory: string;
  readonly records: readonly LoadedRecord[];
}

/** The two filesystem calls the loader makes. Injectable for tests only. */
export interface LoadFileSystem {
  readdir(directory: string): Promise<readonly string[]>;
  readFile(file: string): Promise<Uint8Array>;
}

const nodeFileSystem: LoadFileSystem = {
  readdir: (directory) => readdir(directory),
  readFile: (file) => readFile(file),
};

export interface LoadOptions {
  /** Where the both-present conflict goes. Defaults to stderr; injected in tests. */
  readonly warn?: (line: string) => void;
  /** Test seam; defaults to node:fs/promises. */
  readonly fs?: LoadFileSystem;
}

export interface DuplicateTaskId {
  readonly id: string;
  readonly files: readonly string[];
}

/**
 * A duplicate task id across `tasks/`, `completed/` and `archive/tasks/` fails
 * closed, naming every file (mirrors Tasks' `task_lifecycle_duplicate_identity`).
 */
export class DuplicateTaskIdError extends Error {
  readonly duplicates: readonly DuplicateTaskId[];

  constructor(duplicates: readonly DuplicateTaskId[]) {
    super(
      `duplicate task id across the tracked locations: ${duplicates
        .map((entry) => `${entry.id} (${entry.files.join(", ")})`)
        .join("; ")}`,
    );
    this.name = "DuplicateTaskIdError";
    this.duplicates = duplicates;
  }
}

interface ScanResult {
  readonly records: readonly LoadedRecord[];
  readonly vanished: number;
}

/**
 * Reads the repository's Opum Tasks records. It never writes.
 *
 * On `both` it reads `.opum/tasks/` and surfaces the conflict through `warn`
 * (stderr by default); it never silently picks one. On `none` it returns an
 * empty record set rather than an error: an uninitialised workspace is a fact
 * to show, not a failure.
 */
export async function loadTracker(
  root: string,
  options: LoadOptions = {},
): Promise<LoadedTracker> {
  const fs = options.fs ?? nodeFileSystem;
  const kind = await resolveDataDirectory(root);
  const dataDirectory = activeDataDirectory(kind);

  if (kind === "both") {
    const warn = options.warn ?? ((line: string) => console.error(line));
    warn(BOTH_PRESENT_READ_NOTICE);
  }

  if (kind === "none") {
    return { root, kind, dataDirectory, records: [] };
  }

  // A file that vanishes between the listing and the read may be a move between
  // two of these locations, which one pass can miss in BOTH. Re-scan once, as
  // Tasks does; a file that vanishes again is skipped for good.
  let scan = await scanOnce(root, dataDirectory, fs);
  if (scan.vanished > 0) scan = await scanOnce(root, dataDirectory, fs);

  const duplicates = findDuplicates(scan.records);
  if (duplicates.length > 0) throw new DuplicateTaskIdError(duplicates);

  return { root, kind, dataDirectory, records: scan.records };
}

async function scanOnce(
  root: string,
  dataDirectory: string,
  fs: LoadFileSystem,
): Promise<ScanResult> {
  let vanished = 0;
  const records: LoadedRecord[] = [];
  for (const location of TASK_LOCATIONS) {
    const directory = join(root, dataDirectory, location);
    for (const name of await listJsonFiles(directory, fs)) {
      const file = join(directory, name);
      let bytes: Uint8Array;
      try {
        bytes = await fs.readFile(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          vanished += 1;
          continue;
        }
        throw error;
      }
      const value = decodeRecordBytes(bytes, file);
      try {
        checkRecordVersion(value);
      } catch (error) {
        if (error instanceof UnknownRecordVersionError) {
          throw new TrackerRecordError(file, error.message, { cause: error });
        }
        throw error;
      }
      records.push({ task: parseTaskRecord(value, file), file, location });
    }
  }
  return { records, vanished };
}

async function listJsonFiles(
  directory: string,
  fs: LoadFileSystem,
): Promise<readonly string[]> {
  let names: readonly string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    // Only a missing directory is an empty collection. ENOTDIR and any other
    // error surface, exactly as Tasks surfaces them (N3).
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  // Dotfiles are operational metadata, never authored records (B1), and the
  // plain-name listing follows symlinked records the way Tasks does (N3).
  return names
    .filter((name) => !name.startsWith(".") && name.endsWith(".json"))
    .sort();
}

function findDuplicates(
  records: readonly LoadedRecord[],
): readonly DuplicateTaskId[] {
  const filesById = new Map<string, string[]>();
  for (const record of records) {
    const files = filesById.get(record.task.id);
    if (files === undefined) filesById.set(record.task.id, [record.file]);
    else files.push(record.file);
  }
  return [...filesById.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([id, files]) => ({ id, files }));
}
