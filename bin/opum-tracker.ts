#!/usr/bin/env bun
import { main } from "../src/cli/main.ts";

process.exit(
  main(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  }),
);
