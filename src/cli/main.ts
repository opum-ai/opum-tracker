import { stat } from "node:fs/promises";

import { buildIssueRows } from "../application/issues.ts";
import type { LoadedTracker } from "../application/load-tracker.ts";
import { loadTracker } from "../application/load-tracker.ts";
import { buildOverview } from "../application/overview.ts";
import { readRepositoryName } from "../application/repository.ts";
import { readCurrentRelease } from "../application/current-release.ts";
import { loadDecisions } from "../application/decisions.ts";
import { loadPlanner } from "../application/planner.ts";
import type { Server, ServerOptions } from "../server/serve.ts";
import { startServer } from "../server/serve.ts";
import { VERSION } from "../version.ts";
import { formatLoadError } from "./error-display.ts";

/** Where the CLI writes. Injected so tests assert output without a console. */
export interface CliIO {
  out(line: string): void;
  err(line: string): void;
}

/** Injectable edges, so the CLI is testable without a filesystem or a socket. */
export interface CliDeps {
  readonly cwd?: string;
  readonly load?: typeof loadTracker;
  readonly start?: (options: ServerOptions) => Server;
  readonly repositoryName?: typeof readRepositoryName;
  readonly currentRelease?: typeof readCurrentRelease;
  readonly decisions?: typeof loadDecisions;
  readonly planner?: typeof loadPlanner;
  readonly rootIsDirectory?: (path: string) => Promise<boolean>;
}

export const usage = `opum tracker ${VERSION}

The free, local, single-repository tracker page for the repository it runs in
(DEC-308; rebrand ADR section 14). It reads, and never writes, task records: a
task change runs \`opum tasks\`.

Usage:
  opum-tracker                 serve the page for the current repository
  opum-tracker --json          print the Overview and Issues models as JSON
  opum-tracker --root <path>   read another repository
  opum-tracker --port <n>      bind a port (0 = an OS-chosen free port)
  opum-tracker --help          show this help
  opum-tracker --version       print the version

The server binds 127.0.0.1 and answers GET / only, for Host 127.0.0.1:<port> or
localhost:<port>; on port 80 the bare host is also accepted, as RFC 7230 lets a
client omit the default port. There is no write path.`;

class UsageError extends Error {}

export type Mode = "help" | "version" | "serve";

export interface ParsedArgs {
  readonly mode: Mode;
  readonly json: boolean;
  readonly root?: string;
  readonly port?: number;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  let json = false;
  let root: string | undefined;
  let port: number | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") return { mode: "help", json };
    if (arg === "--version" || arg === "-v") return { mode: "version", json };
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--root") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new UsageError("--root needs a directory value");
      }
      root = value;
      index += 1;
      continue;
    }
    if (arg === "--port") {
      const value = argv[index + 1];
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new UsageError("--port needs an integer between 0 and 65535");
      }
      const parsed = Number(value);
      if (parsed < 0 || parsed > 65535) {
        throw new UsageError("--port needs an integer between 0 and 65535");
      }
      port = parsed;
      index += 1;
      continue;
    }
    throw new UsageError(`unknown argument "${arg}"`);
  }

  return {
    mode: "serve",
    json,
    ...(root === undefined ? {} : { root }),
    ...(port === undefined ? {} : { port }),
  };
}

/**
 * `number` is an exit code; `null` means a server started and the process must
 * stay alive (the caller must not `process.exit`).
 */
export async function main(
  argv: readonly string[],
  io: CliIO,
  deps: CliDeps = {},
): Promise<number | null> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`opum-tracker: ${error.message}`);
      io.err("Run `opum-tracker --help` for usage.");
      return 2;
    }
    throw error;
  }

  if (parsed.mode === "version") {
    io.out(VERSION);
    return 0;
  }
  if (parsed.mode === "help") {
    io.out(usage);
    return 0;
  }

  const root = parsed.root ?? deps.cwd ?? process.cwd();
  const load = deps.load ?? loadTracker;

  const rootIsDirectory =
    deps.rootIsDirectory ??
    (async (path: string) => {
      try {
        return (await stat(path)).isDirectory();
      } catch {
        return false;
      }
    });
  if (!(await rootIsDirectory(root))) {
    io.err(`opum-tracker: ${root} is not a directory`);
    return 1;
  }

  let loaded: LoadedTracker;
  try {
    loaded = await load(root, { warn: (line) => io.err(line) });
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    io.err(`opum-tracker: ${name}: ${formatLoadError(error)}`);
    return 1;
  }

  if (loaded.kind === "none") {
    io.err(
      `opum-tracker: no Opum Tasks data directory in ${root} (.opum/tasks/ or .quest/); the page has no records.`,
    );
  }

  let repository: string;
  try {
    repository = await (deps.repositoryName ?? readRepositoryName)(
      root,
      loaded.dataDirectory,
    );
  } catch (error) {
    // OTRK-7 item 3: an unreadable workspace.toml (EACCES, EISDIR) is one
    // line naming the reason, never an uncaught stack trace.
    io.err(
      `opum-tracker: could not read the repository name: ${formatLoadError(error)}`,
    );
    return 1;
  }

  let release: Awaited<ReturnType<typeof readCurrentRelease>>;
  try {
    release = await (deps.currentRelease ?? readCurrentRelease)(root, {
      warn: (line) => io.err(line),
    });
  } catch (error) {
    io.err(
      `opum-tracker: could not read the current release: ${formatLoadError(error)}`,
    );
    return 1;
  }

  let decisions: Awaited<ReturnType<typeof loadDecisions>>;
  try {
    decisions = await (deps.decisions ?? loadDecisions)(
      loaded.root,
      loaded.dataDirectory,
      loaded.records,
    );
  } catch (error) {
    io.err(
      `opum-tracker: could not read the decisions: ${formatLoadError(error)}`,
    );
    return 1;
  }

  let planner: Awaited<ReturnType<typeof loadPlanner>>;
  try {
    planner = await (deps.planner ?? loadPlanner)(
      loaded.root,
      loaded.dataDirectory,
      loaded.records,
    );
  } catch (error) {
    io.err(
      `opum-tracker: could not read the planner: ${formatLoadError(error)}`,
    );
    return 1;
  }

  if (parsed.json) {
    io.out(
      JSON.stringify(
        {
          repository,
          kind: loaded.kind,
          dataDirectory: loaded.dataDirectory,
          overview: buildOverview(loaded, repository),
          issues: buildIssueRows(loaded.records),
          release,
          decisions,
          planner,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  const start = deps.start ?? startServer;
  let server: Server;
  try {
    server = start({
      loaded,
      repository,
      release,
      decisions,
      planner,
      ...(parsed.port === undefined ? {} : { port: parsed.port }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(`opum-tracker: could not start the server on 127.0.0.1: ${message}`);
    return 1;
  }
  io.out(`Opum Tracker for ${repository}`);
  io.out(`Serving ${server.url.toString()}`);
  io.out("Press Ctrl+C to stop.");
  return null;
}
