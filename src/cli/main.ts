import { stat } from "node:fs/promises";

import { readRepositoryName } from "../application/repository.ts";
import { releaseFrom } from "../application/current-release.ts";
import type { FileTimes } from "../data/file-times.ts";
import { createLive, type LiveClock } from "../data/live.ts";
import { folderSource, watchedTimes } from "../data/project-folder.ts";
import { type Asking, readOnce, type ReadResult } from "../data/read-once.ts";
import { createRunner } from "../data/run-command.ts";
import { readSettled, type Settled } from "../data/settle.ts";
import { startRuleProject } from "../data/start-program.ts";
import { BOTH_PRESENT_READ_NOTICE } from "../domain/data-directory.ts";
import { buildJson, type TrackerJson } from "../model/json.ts";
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
  readonly start?: (options: ServerOptions) => Server | Promise<Server>;
  readonly repositoryName?: typeof readRepositoryName;
  readonly rootIsDirectory?: (path: string) => Promise<boolean>;
  /** One round of questions. */
  readonly read?: (
    startFolder: string,
    signal?: AbortSignal,
    asking?: Asking,
  ) => Promise<ReadResult>;
  /** The file times looked at before and after a round. */
  readonly readTimes?: () => Promise<FileTimes>;
  /** The clock of the limits of time. */
  readonly clock?: LiveClock;
  /** Only for the test that shows why the second look is needed. */
  readonly verify?: boolean;
  /** The release from the tags that round listed. */
  readonly releaseFrom?: typeof releaseFrom;
  /** Takes what ends every command and the server, for Ctrl+C and SIGTERM. */
  readonly atStop?: (stop: () => Promise<void>) => void;
}

function noRecords(root: string): string {
  return `opum-tracker: no Opum Tasks data directory in ${root} (.opum/tasks/ or .quest/); the page has no records.`;
}

const INCOMPLETE =
  "Warning: the records kept changing, so this output may be incomplete.";

interface Gathered {
  readonly data: TrackerJson;
  /** The records never stayed quiet; see {@link Settled.incomplete}. */
  readonly incomplete: boolean;
}

/** The name and the release that belong to one round's answers, or the line
 * that says which of them could not be read. */
type Facts =
  | {
      readonly repository: string;
      readonly release: Awaited<ReturnType<typeof releaseFrom>>;
      readonly warnings: readonly string[];
    }
  | { readonly failure: string };

async function readFacts(
  result: Extract<ReadResult, { ok: true }>,
  deps: CliDeps,
): Promise<Facts> {
  let repository: string;
  try {
    repository = await (deps.repositoryName ?? readRepositoryName)(
      result.root,
      result.dataDirectory,
    );
  } catch (error) {
    // OTRK-7 item 3: an unreadable workspace.toml (EACCES, EISDIR) is one
    // line naming the reason, never an uncaught stack trace.
    return {
      failure: `opum-tracker: could not read the repository name: ${formatLoadError(error)}`,
    };
  }
  const warnings: string[] = [];
  try {
    const release = await (deps.releaseFrom ?? releaseFrom)(
      result.root,
      result.tagOutput,
      { warn: (line) => warnings.push(line) },
    );
    return { repository, release, warnings };
  } catch (error) {
    return {
      failure: `opum-tracker: could not read the current release: ${formatLoadError(error)}`,
    };
  }
}

/**
 * What `--json` prints and the page shows: everything comes from the commands;
 * no record is read here. Null once the reason is on stderr.
 */
async function gather(
  io: CliIO,
  deps: CliDeps,
  read: (signal: AbortSignal, asking: Asking) => Promise<ReadResult>,
  readTimes: () => Promise<FileTimes>,
  stop: AbortSignal,
): Promise<Gathered | null> {
  let settled: Settled;
  // Read within the round, so that its second look covers them too.
  const factsOf = new WeakMap<ReadResult, Facts>();
  try {
    settled = await readSettled({
      read: async (signal, asking) => {
        const result = await read(signal, asking);
        if (result.ok) factsOf.set(result, await readFacts(result, deps));
        return result;
      },
      readTimes,
      signal: stop,
      ...(deps.clock === undefined ? {} : { clock: deps.clock }),
      ...(deps.verify === undefined ? {} : { verify: deps.verify }),
    });
  } catch (error) {
    // A command ended by Ctrl+C is not an error to report.
    if (!stop.aborted) io.err(`opum-tracker: ${formatLoadError(error)}`);
    return null;
  }
  const { result, incomplete } = settled;
  if (!result.ok) {
    io.err(`opum-tracker: ${result.sentence}`);
    return null;
  }
  if (result.kind === "both") io.err(BOTH_PRESENT_READ_NOTICE);
  if (result.kind === "none") io.err(noRecords(result.root));
  for (const warning of result.warnings) io.err(warning);
  if (incomplete) io.err(INCOMPLETE);

  // Set for every result of `read` above.
  const facts = factsOf.get(result) as Facts;
  if ("failure" in facts) {
    io.err(facts.failure);
    return null;
  }
  for (const warning of facts.warnings) io.err(warning);

  const data = buildJson(result.answers, {
    repository: facts.repository,
    kind: result.kind,
    dataDirectory: result.dataDirectory,
    release: facts.release,
  });
  return { data, incomplete };
}

export const usage = `opum tracker ${VERSION}

The free, local, single-repository tracker page for the repository it runs in.
It reads, and never writes, task records. To change a task, use \`opum-tasks\`.

Usage:
  opum-tracker                 serve the page for the current repository
  opum-tracker --json          print everything the page shows as JSON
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

  let root: string;
  try {
    // Asked also with --root: from a deleted folder nothing is started.
    const here = deps.cwd ?? process.cwd();
    root = parsed.root ?? here;
  } catch {
    io.err(
      "The current folder no longer exists. Change to another folder and try again.",
    );
    return 1;
  }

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

  const runner = createRunner({
    project: await startRuleProject(root),
    startFolder: root,
  });
  // Nothing is looked at or started until a page asks.
  const live = createLive({ startFolder: root, runner });
  let server: Server | undefined;
  const stopping = new AbortController();
  deps.atStop?.(async () => {
    stopping.abort();
    server?.stop(true);
    await live.stop();
  });

  // The folder Git names, shared by the looks and the commands of a round.
  const folders = folderSource(root);
  const gathered = await gather(
    io,
    deps,
    (signal, asking) =>
      deps.read === undefined
        ? readOnce(root, runner, { signal, asking, folders })
        : deps.read(root, signal, asking),
    deps.readTimes ??
      (async () => {
        const project = await folders.forLook(runner, stopping.signal);
        return watchedTimes(root, project);
      }),
    stopping.signal,
  );
  if (gathered === null) return 1;
  const { data, incomplete } = gathered;

  if (parsed.json) {
    // The one extra key, after all others, and only when it is true.
    const printed = incomplete ? { ...data, stillChanging: true } : data;
    io.out(JSON.stringify(printed, null, 2));
    return 0;
  }

  const start = deps.start ?? startServer;
  try {
    server = await start({
      data,
      live,
      ...(parsed.port === undefined ? {} : { port: parsed.port }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(`opum-tracker: could not start the server on 127.0.0.1: ${message}`);
    return 1;
  }
  io.out(`Opum Tracker for ${data.repository}`);
  io.out(`Serving ${server.url.toString()}`);
  io.out("Press Ctrl+C to stop.");
  return null;
}
