#!/usr/bin/env node
import { main } from "../cli/main.ts";
import { formatLoadError } from "../cli/error-display.ts";
import {
  OutputError,
  outputErrorSentence,
  writeOutput,
} from "../cli/write-output.ts";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;
/** Ending the commands has this long; the program then ends all the same. */
const STOP_MS = 1_500;
const stops: Array<() => Promise<void>> = [];
let stopping = false;

/** The commands run in groups of their own, so Ctrl+C does not reach them. */
function onSignal(signal: NodeJS.Signals): void {
  if (stopping) return;
  stopping = true;
  let limit: NodeJS.Timeout | undefined;
  void Promise.race([
    Promise.allSettled(stops.map((stop) => stop())),
    new Promise((resolve) => {
      limit = setTimeout(resolve, STOP_MS);
    }),
  ]).finally(() => {
    clearTimeout(limit);
    // Without the handlers the signal ends the program as it would have.
    for (const name of SIGNALS) process.removeListener(name, onSignal);
    process.kill(process.pid, signal);
  });
}

// A real top-level catch: any step main did not itself guard prints one line
// instead of an uncaught stack trace.
try {
  const writes: Promise<unknown>[] = [];
  const io = {
    out: (line: string) => {
      const writing = writeOutput(`${line}\n`);
      writes.push(writing);
      // Marked handled until awaited below, so a failed write is never an
      // unhandled rejection.
      writing.catch(() => undefined);
    },
    err: (line: string) => console.error(line),
  };
  const code = await main(process.argv.slice(2), io, {
    atStop: (stop) => {
      stops.push(stop);
      if (stops.length === 1)
        for (const name of SIGNALS) process.on(name, onSignal);
    },
  });

  // `null` means a server is running and keeps the process alive. The exit
  // code is only set, never forced with process.exit: stdout goes through
  // writeOutput, and the process ends once everything has been delivered.
  if (code !== null) process.exitCode = code;
  await Promise.all(writes);
} catch (error) {
  if (error instanceof OutputError) {
    console.error(outputErrorSentence(error));
  } else {
    console.error(`opum-tracker: ${formatLoadError(error)}`);
  }
  process.exitCode = 1;
}
