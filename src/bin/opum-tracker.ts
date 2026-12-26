#!/usr/bin/env node
import { main } from "../cli/main.ts";
import { formatLoadError } from "../cli/error-display.ts";

// A real top-level catch: any step main did not itself guard prints one line
// instead of an uncaught stack trace.
try {
  const code = await main(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });

  // `null` means a server is running and keeps the process alive. The exit
  // code is only set, never forced with process.exit: a pipe is written
  // asynchronously, and the process ends once everything has been delivered.
  if (code !== null) process.exitCode = code;
} catch (error) {
  console.error(`opum-tracker: ${formatLoadError(error)}`);
  process.exitCode = 1;
}
