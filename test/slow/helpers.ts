// OTRK-18: what the slow tests share. The commands are the real Opum Tasks
// 1.0.1 and the real Git on a generated project, followed by Tracker's own
// code. Between Tracker and Opum Tasks stands a small program on PATH: it
// writes down every command, can hold one back, and then starts the real one.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import type { Question } from "../../src/data/commands.ts";
import { createLive, type Live, type LiveView } from "../../src/data/live.ts";
import { createRunner, type Runner } from "../../src/data/run-command.ts";
import {
  endStartedPrograms,
  watchFolder,
  watchGroup,
} from "../helpers/leftovers.ts";
import type { Project } from "../helpers/project.ts";
import { gitFolder, programEnvironment, toolsPath } from "../helpers/tools.ts";

/** Milliseconds a command is held back before the real one starts, by its
 * first word; `ready` is `task list --ready`. */
export type Delays = Partial<
  Record<
    "task" | "ready" | "question" | "decision" | "milestone" | "draft",
    number
  >
>;

export interface CommandLog {
  readonly pid: number;
  readonly args: readonly string[];
  /** Set on the line written when the command has ended. */
  readonly code?: number;
}

export interface Following {
  readonly live: Live;
  /** Every view Tracker gave a number to, in order. */
  readonly views: readonly LiveView[];
  /** What the small program wrote down. */
  readonly log: () => readonly CommandLog[];
  /** The most that any one question for Opum Tasks was out at the same
   * time; Git is also asked beside the rounds. */
  readonly mostAtOnce: () => number;
  /** When the list of all tasks was asked for, once per round. */
  readonly roundStarts: () => readonly number[];
  /** Ends following and every program; gives what is still running. */
  readonly end: () => Promise<readonly string[]>;
}

function wrapper(real: string, log: string, delays: Delays): string {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const note = (entry) =>
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, args, ...entry }) + "\\n");
const delays = ${JSON.stringify(delays)};
const delay = delays[args.includes("--ready") ? "ready" : args[0]];
note({});
setTimeout(() => {
  const child = require("node:child_process").spawn(
    process.execPath,
    [${JSON.stringify(real)}, ...args],
    { stdio: "inherit" },
  );
  child.on("close", (code) => {
    note({ code: code ?? 1 });
    process.exitCode = code ?? 1;
  });
}, delay ?? 0);
`;
}

export function git(project: Project, ...args: string[]): void {
  const result = spawnSync("git", gitArguments(project, args), {
    encoding: "utf8",
    env: gitVariables(project),
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** As {@link git}, without stopping everything else meanwhile. */
export function gitMeanwhile(
  project: Project,
  ...args: string[]
): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn("git", gitArguments(project, args), {
      stdio: "ignore",
      env: gitVariables(project),
    });
    child.on("error", fail);
    child.on("close", (code) => {
      if (code === 0) done();
      else fail(new Error(`git ${args.join(" ")} ended with ${code}`));
    });
  });
}

function gitArguments(project: Project, args: readonly string[]): string[] {
  return [
    "-C",
    project.root,
    "-c",
    "user.name=Willowbrook Seed",
    "-c",
    "user.email=seed@example.invalid",
    ...args,
  ];
}

function gitVariables(project: Project): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: project.home,
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

/** A second branch in which every list the page shows is different. */
export function otherBranch(project: Project): void {
  git(project, "switch", "-q", "-c", "other");
  const data = join(project.root, project.dataDirectory);
  const copy = (from: string, to: string, change: object): void => {
    const record = JSON.parse(readFileSync(from, "utf8")) as object;
    writeFileSync(to, `${JSON.stringify({ ...record, ...change })}\n`);
  };
  const tasks = dirname(taskFile(project, "DEM-2"));
  for (let number = 2001; number <= 2100; number += 1)
    copy(taskFile(project, "DEM-2"), join(tasks, `DEM-${number}.json`), {
      id: `DEM-${number}`,
      title: `Carry the ${number} labels over`,
    });
  copy(
    join(data, "questions", "Q-1.json"),
    join(data, "questions", "Q-11.json"),
    { id: "Q-11" },
  );
  copy(join(data, "drafts", "D-1.json"), join(data, "drafts", "D-11.json"), {
    id: "D-11",
  });
  const file = join(data, "planning.json");
  const planning = JSON.parse(readFileSync(file, "utf8")) as {
    milestones: Array<object>;
    decisions: Array<object>;
  };
  planning.milestones.push({ ...planning.milestones[0], id: "M-7" });
  planning.decisions.push({ ...planning.decisions[0], id: "DEC-9" });
  writeFileSync(file, `${JSON.stringify(planning)}\n`);
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "another state of the example");
  git(project, "switch", "-q", "main");
}

/** The real Opum Tasks behind the small program, and the environment to find
 * it. */
export function commands(project: Project, delays: Delays = {}) {
  const scratch = dirname(project.root);
  watchFolder(scratch);
  const bin = join(project.home, "bin");
  mkdirSync(bin, { recursive: true });
  const logFile = join(project.home, "commands.log");
  const real = realpathSync(join(toolsPath("1.0.1"), "opum-tasks"));
  writeFileSync(join(bin, "opum-tasks"), wrapper(real, logFile, delays));
  chmodSync(join(bin, "opum-tasks"), 0o755);

  const gits = gitFolder();
  const env = programEnvironment([bin, gits.folder], project.home);
  const log = (): readonly CommandLog[] => {
    if (!existsSync(logFile)) return [];
    const lines = readFileSync(logFile, "utf8").split("\n");
    // The last piece is empty, or a line that is still being written.
    lines.pop();
    const entries = lines.map((line) => JSON.parse(line) as CommandLog);
    for (const entry of entries) watchGroup(entry.pid);
    return entries;
  };
  return { env, log, remove: gits.remove };
}

export function follow(
  project: Project,
  options: { delays?: Delays; verify?: boolean } = {},
): Following {
  const { env, log, remove } = commands(project, options.delays);

  const runner = createRunner({
    project: project.root,
    startFolder: project.root,
    env,
  });
  const out = new Map<string, number>();
  let mostAtOnce = 0;
  const roundStarts: number[] = [];
  const counted: Runner = {
    ask: (question: Question, signal?: AbortSignal) => {
      if (question.kind === "git") return runner.ask(question, signal);
      const key = JSON.stringify([question.kind, question.args]);
      const now = (out.get(key) ?? 0) + 1;
      out.set(key, now);
      mostAtOnce = Math.max(mostAtOnce, now);
      if (question.id === "taskList-1") roundStarts.push(performance.now());
      return runner
        .ask(question, signal)
        .finally(() => out.set(key, (out.get(key) ?? 1) - 1));
    },
    stop: () => runner.stop(),
  };

  const views: LiveView[] = [];
  const live = createLive({
    startFolder: project.root,
    runner: counted,
    env,
    ...(options.verify === undefined ? {} : { verify: options.verify }),
  });
  live.subscribe(() => views.push(live.current()));

  return {
    live,
    views,
    log,
    mostAtOnce: () => mostAtOnce,
    roundStarts: () => roundStarts,
    end: async () => {
      await live.stop();
      log();
      const left = await endStartedPrograms();
      remove();
      return left;
    },
  };
}

export const pause = (ms: number) =>
  new Promise<void>((done) => setTimeout(done, ms));

/** Wait until `what` is true; gives how long that took. */
export async function until(
  what: () => boolean,
  ms: number,
  name = "it",
): Promise<number> {
  const began = performance.now();
  while (!what()) {
    if (performance.now() - began > ms)
      throw new Error(`${name} did not happen within ${ms} ms`);
    await pause(20);
  }
  return performance.now() - began;
}

/** The file of one active task. */
export function taskFile(project: Project, id: string): string {
  return join(project.root, project.dataDirectory, "tasks", `${id}.json`);
}

/** Replace a file as a whole, as the tools that write records do. */
export function replaceFile(path: string, text: string): void {
  const next = `${path}.tmp`;
  writeFileSync(next, text);
  renameSync(next, path);
}

export function retitle(path: string, title: string): void {
  const record = JSON.parse(readFileSync(path, "utf8")) as { title: string };
  record.title = title;
  replaceFile(path, `${JSON.stringify(record)}\n`);
}

export function titleOf(view: LiveView, id: string): string | undefined {
  return view.view?.tasks.find((task) => task.id === id)?.title;
}
