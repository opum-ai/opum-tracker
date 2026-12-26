// The part of the old reader that decodes a record file. Tracker reads no
// record any more; this stays as the comparison for what it prints.
import { TrackerRecordError } from "../../src/adapters/records/codec.ts";
import type { TaskRecord } from "../../src/domain/task-record.ts";
import { taskRecordSchema } from "../../src/domain/task-record.ts";

/**
 * Decode authored bytes strictly: malformed UTF-8 and malformed JSON never
 * normalize input. Mirrors opum-tasks' codec. No version knowledge here; the
 * loader owns that.
 */
export function decodeRecordBytes(bytes: Uint8Array, file: string): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new TrackerRecordError(file, "record is not valid UTF-8", {
      cause: error,
    });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new TrackerRecordError(file, "record is not valid JSON", {
      cause: error,
    });
  }
}

/** Validate a decoded value against the known task-record contract. */
export function parseTaskRecord(value: unknown, file: string): TaskRecord {
  const parsed = taskRecordSchema.safeParse(value);
  if (!parsed.success) {
    throw new TrackerRecordError(
      file,
      `record does not match the known task schema: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"} ${issue.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data;
}
