import { VERSION } from "../version.ts";

/** Where the CLI writes. Injected so tests assert output without a console. */
export interface CliIO {
  out(line: string): void;
  err(line: string): void;
}

export const usage = `opum tracker ${VERSION}

The free, local, single-repository tracker page for the repository it runs in
(DEC-308; rebrand ADR section 14). Read-only over task records: a task change
runs \`opum tasks\`.

Usage:
  opum-tracker            serve the tracker page for the current repository
  opum-tracker --help     show this help
  opum-tracker --version  print the version

The read model and the first read-only slice (Overview and Issues) land in
OTRK-2 and OTRK-3; this bootstrap serves help and version only.`;

/**
 * The CLI entry point, pure over (argv, io): no globals, no file access. The
 * page server arrives with the first slice; in the bootstrap only the version
 * and help surfaces exist.
 */
export function main(argv: readonly string[], io: CliIO): number {
  const [command] = argv;
  if (command === "--version" || command === "-v") {
    io.out(VERSION);
    return 0;
  }
  if (command === "--help" || command === "-h" || command === undefined) {
    io.out(usage);
    return 0;
  }
  io.err(`opum-tracker: unknown command "${command}"`);
  io.err("Run `opum-tracker --help` for usage.");
  return 2;
}
