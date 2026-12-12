#!/usr/bin/env bun
import { main } from "../src/cli/main.ts";
import { formatLoadError } from "../src/cli/error-display.ts";

// A real top-level catch: any step main did not itself guard prints one line
// instead of an uncaught stack trace.
try {
  const code = await main(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });

  // `null` means a server is running and must keep the process alive.
  if (code !== null) process.exit(code);
} catch (error) {
  console.error(`opum-tracker: ${formatLoadError(error)}`);
  process.exit(1);
}
