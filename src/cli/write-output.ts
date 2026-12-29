/**
 * src/cli/write-output.ts — one counted write for everything the program
 * prints to stdout, so a failed write is never a success.
 *
 * stdout that is a terminal, a pipe or a socket is written with
 * `process.stdout.write` and its callback: a reader that stops reading is
 * "reader-gone" and the process still exits 0, every other error fails the
 * write. Everything else (a file, /dev/null, /dev/full) is written with
 * `writeSync` in a loop until every byte is counted, because an asynchronous
 * write to a file can lose bytes without failing the callback, and a full
 * disk would then end the process with exit 0 and a cut file. EAGAIN (a slow
 * target) is tried again, not a failure.
 */
import { fstatSync, writeSync as fsWriteSync } from "node:fs";

/** A failed write. The CLI reports it with {@link outputErrorSentence}. */
export class OutputError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "OutputError";
  }
}

/** The one sentence a failed write is reported with. */
export function outputErrorSentence(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `opum-tracker: could not write the whole output: ${reason}`;
}

/** What writeOutput writes to. The default is the process's own stdout. */
export interface OutputTarget {
  /** The descriptor to classify the target by and to write with writeSync. */
  readonly fd?: number;
  /** True when the target is a terminal (a character device that is a TTY). */
  readonly isTTY?: boolean;
  /** The asynchronous write of a terminal, a pipe or a socket. */
  write(
    chunk: Uint8Array,
    callback: (error: NodeJS.ErrnoException | null) => void,
  ): boolean;
  /** The counted synchronous write of everything else. */
  writeSync(chunk: Uint8Array): number;
}

const defaultTarget: OutputTarget = {
  fd: 1,
  isTTY: process.stdout.isTTY,
  write: (chunk, callback) =>
    process.stdout.write(chunk, (error) => callback(error ?? null)),
  writeSync: (chunk) => fsWriteSync(1, chunk),
};

// A failed write is answered by the callback above. The socket's own 'error'
// event would otherwise end the process with a stack trace, so it is heard
// and ignored; the callback still decides.
process.stdout.on("error", () => {});

/**
 * True for a terminal, a pipe or a socket, which are written asynchronously.
 * Everything else — a file, /dev/null, /dev/full — is written counted. A
 * target that cannot be classified goes the counted way, which reports the
 * failure instead of hiding it.
 */
function writtenAsStream(target: OutputTarget): boolean {
  try {
    const stats = fstatSync(target.fd ?? 1);
    if (stats.isFIFO() || stats.isSocket()) return true;
    return stats.isCharacterDevice() && target.isTTY === true;
  } catch {
    return false;
  }
}

/** The pause between two tries on a slow target, so a retry never spins. */
const RETRY_PAUSE_MS = 10;

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export type WriteOutcome = "written" | "reader-gone";

/**
 * Write `text` to stdout and answer what happened: "written" when every byte
 * was delivered, "reader-gone" when a pipe or socket reader stopped reading
 * (the process exits 0). A failed write throws {@link OutputError}.
 */
export async function writeOutput(
  text: string,
  target: OutputTarget = defaultTarget,
): Promise<WriteOutcome> {
  const bytes = Buffer.from(text, "utf8");
  if (writtenAsStream(target)) {
    return await new Promise<WriteOutcome>((resolve, reject) => {
      target.write(bytes, (error) => {
        if (error === null) resolve("written");
        else if (error.code === "EPIPE") resolve("reader-gone");
        else reject(new OutputError(error.message));
      });
    });
  }
  for (let offset = 0; offset < bytes.length; ) {
    let written: number;
    try {
      written = target.writeSync(bytes.subarray(offset));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAGAIN" || code === "EWOULDBLOCK") {
        await pause(RETRY_PAUSE_MS);
        continue;
      }
      // Windows: a pipe can come this way, and only a pipe or socket says it.
      if (code === "EPIPE") return "reader-gone";
      throw new OutputError(
        error instanceof Error ? error.message : String(error),
      );
    }
    if (written === 0) {
      // Nothing counted: the target is slow. Try again, as with EAGAIN.
      await pause(RETRY_PAUSE_MS);
      continue;
    }
    offset += written;
  }
  return "written";
}
