import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  decodeRecordBytes,
  parseTaskRecord,
} from "../adapters/records/codec.ts";
import { TrackerRecordError } from "../adapters/records/codec.ts";
import { resolveDataDirectory } from "../adapters/data-directory.ts";
import {
  activeDataDirectory,
  BOTH_PRESENT_READ_NOTICE,
  type DataDirectoryKind,
} from "../domain/data-directory.ts";
import {
  checkRecordVersion,
  UnknownRecordVersionError,
} from "../domain/record-version.ts";
import type { TaskRecord } from "../domain/task-record.ts";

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

export interface LoadOptions {
  /** Where the both-present conflict goes. Defaults to stderr; injected in tests. */
  readonly warn?: (line: string) => void;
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
  const kind = await resolveDataDirectory(root);
  const dataDirectory = activeDataDirectory(kind);

  if (kind === "both") {
    const warn = options.warn ?? ((line: string) => console.error(line));
    warn(BOTH_PRESENT_READ_NOTICE);
  }

  if (kind === "none") {
    return { root, kind, dataDirectory, records: [] };
  }

  const records: LoadedRecord[] = [];
  for (const location of TASK_LOCATIONS) {
    const directory = join(root, dataDirectory, location);
    for (const name of await listJsonFiles(directory)) {
      const file = join(directory, name);
      const value = decodeRecordBytes(await readFile(file), file);
      try {
        checkRecordVersion(value);
      } catch (error) {
        if (error instanceof UnknownRecordVersionError) {
          throw new TrackerRecordError(file, error.message, { cause: error });
        }
        throw error;
      }
      records.push({
        task: parseTaskRecord(value, file),
        file,
        location,
      });
    }
  }

  return { root, kind, dataDirectory, records };
}

async function listJsonFiles(directory: string): Promise<readonly string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A missing location is expected (not every workspace has an archive).
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}
