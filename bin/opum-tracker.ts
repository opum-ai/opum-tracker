#!/usr/bin/env bun
import { main } from "../src/cli/main.ts";

const code = await main(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});

// `null` means a server is running and must keep the process alive.
if (code !== null) process.exit(code);
