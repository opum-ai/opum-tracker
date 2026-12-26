/** Why a record cannot be read. One error type so the CLI can print a single
 * clear line and exit non-zero (fail closed), naming the file. */
export class TrackerRecordError extends Error {
  readonly file: string;

  constructor(file: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TrackerRecordError";
    this.file = file;
  }
}
