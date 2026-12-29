/**
 * data/run-command.ts — the runner that asks the fixed list
 * (src/data/commands.ts) through the tracker's own start rule
 * (src/data/start-program.ts), with the limits of design section 2:
 *
 *   - at most `limit` commands at once (six); a further question waits;
 *   - an answer is given only once the command has ended and all its output is
 *     read;
 *   - each command gets `timeoutMs` (ten seconds) for that; a longer one is
 *     ended, also when the program itself is gone and something it started
 *     still holds the output open;
 *   - equal questions share one answer: the command starts once, every asker
 *     gets the same answer object. A command that is being ended takes no new
 *     asker: the next one gets a fresh start, after the old one is over;
 *   - output is collected without a size limit;
 *   - ending a command also ends what it started: a process group on Mac and
 *     Linux, a task tree on Windows;
 *   - `OPUM_TASKS_TASK_STORE` and `QUEST_TASK_STORE` are removed from the
 *     environment of every command, together with the redirecting Git
 *     variables (src/data/git-environment.ts);
 *   - an aborted asker stops waiting; when the last asker of a question
 *     aborts, the command is ended too;
 *   - `stop()` ends everything that runs and refuses new questions.
 *
 * An answer is `ok`, `failed`, `missing` (no program on the allowed PATH),
 * `only-in-project` (the program exists only in the project's
 * node_modules/.bin), `timed-out` or `refused` (the start rule said no).
 */
import { spawn } from "node:child_process";
import { join } from "node:path";

import type { Question, QuestionKind } from "./commands.ts";
import { isRedirectingGitVariable } from "./git-environment.ts";
import {
  isRefusedProgram,
  planStart,
  startRefusal,
  type StartEnvironment,
  type StartPlan,
} from "./start-program.ts";

export type Answer =
  | { readonly kind: "ok"; readonly stdout: string }
  | {
      readonly kind: "failed";
      readonly exitCode: number | null;
      readonly stderr: string;
    }
  | { readonly kind: "missing" }
  | { readonly kind: "only-in-project" }
  | { readonly kind: "timed-out" }
  | { readonly kind: "refused"; readonly reason: string };

/** The clock for timeouts; injected in tests, by default one that setting the
 * system's time does not move. */
export interface Clock {
  /** Milliseconds from a fixed point; never goes back. */
  readonly now: () => number;
  /** Resolves once `time` is reached; resolving earlier is fine. When `signal`
   * aborts, nobody waits any more and the timer behind it is to be dropped. */
  readonly until: (time: number, signal?: AbortSignal) => Promise<void>;
}

const monotonicClock: Clock = {
  now: () => performance.now(),
  until: (time, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, time - performance.now()));
      signal?.addEventListener("abort", done, { once: true });
    }),
};

/** One started command: the runner's view of the child and its group. */
export interface StartedCommand {
  readonly pid: number | undefined;
  readonly onStdout: (handler: (chunk: string) => void) => void;
  readonly onStderr: (handler: (chunk: string) => void) => void;
  /** Fires once: the command ended and all its output has been read. */
  readonly onClose: (
    handler: (code: number | null, signal: string | null) => void,
  ) => void;
  readonly onSpawnError: (handler: (error: Error) => void) => void;
  /** Ends the command and everything it started. */
  readonly killGroup: (signal: "SIGTERM" | "SIGKILL") => void;
  /** True while something of the command is known to run and may be ended. */
  readonly groupAlive: () => boolean;
  /** Lets go of the output and every timer; nothing more is read. */
  readonly release: () => void;
}

/** Performs the start of a planned command; the test seam. */
export type StartCommand = (plan: StartPlan, cwd: string) => StartedCommand;

/** The grace between the polite signal and the forced one. */
const GRACE_MS = 1000;

/** How long the answer waits for the command to be gone after the forced
 * signal: Windows ends it through `taskkill`, which takes a moment. A process
 * that still cannot be ended then holds the answer no longer. */
const FORCED_MS = 5000;

/** How often a group is looked at once its first process has ended. */
const WATCH_MS = 50;

/**
 * The process group of one command on Mac and Linux, and whether it is still
 * ours. A group's number is the pid of its first process.
 *
 *   - While that process has not ended, the number is ours.
 *   - Afterwards the system keeps the number for the group as long as one
 *     member lives, and gives it to nobody else.
 *   - So the group stays ours only as long as every look finds it not empty
 *     and finds no process with its number. The first look that fails that
 *     ends it for good: from then on nothing is signalled.
 *
 * The caller looks at least every WATCH_MS from the moment the first process
 * ends.
 */
export function processGroup(
  pid: number,
  leaderEnded: () => boolean,
  send: (target: number, signal: NodeJS.Signals | 0) => void = (
    target,
    sig,
  ) => {
    process.kill(target, sig);
  },
): {
  readonly alive: () => boolean;
  readonly signal: (signal: "SIGTERM" | "SIGKILL") => void;
} {
  let lost = false;
  const exists = (target: number): boolean => {
    try {
      send(target, 0);
      return true;
    } catch (error) {
      // A single process we may not signal exists all the same.
      return target > 0 && (error as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  const alive = (): boolean => {
    if (!lost && leaderEnded()) lost = exists(pid) || !exists(-pid);
    return !lost;
  };
  return {
    alive,
    signal: (signal) => {
      if (!alive()) return;
      try {
        send(-pid, signal);
      } catch {
        // The group is already gone.
      }
    },
  };
}

/** How `taskkill` is started; the test seam. */
export type StartKiller = (
  file: string,
  args: string[],
  options: { stdio: "ignore"; windowsHide: true },
) => { on: (event: "error", listener: (error: Error) => void) => unknown };

/** Windows: ends a process and its whole tree through `taskkill /T`. */
export function endWindowsTree(
  pid: number,
  force: boolean,
  start: StartKiller = (file, args, options) => spawn(file, args, options),
): void {
  const taskkill = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "taskkill.exe",
  );
  // A taskkill that cannot start must not end the tracker, whether the start
  // throws or reports it later.
  try {
    const killer = start(
      taskkill,
      ["/pid", String(pid), "/T", ...(force ? ["/F"] : [])],
      { stdio: "ignore", windowsHide: true },
    );
    killer.on("error", () => {});
  } catch {
    // Nothing more can be done; the command is answered all the same.
  }
}

/**
 * The real start: the full argv, never through a shell, in its own process
 * group so a kill reaches the program and everything it started. On Windows
 * the group kill goes through `taskkill /T`, which ends the whole tree; that
 * path is not tried on a Windows machine by the author, and the CI start-file
 * job runs the kill test there. Once the first process has ended, Windows has
 * no tree to name, and nothing is signalled.
 */
function startProcess(plan: StartPlan, cwd: string): StartedCommand {
  const child = spawn(plan.argv[0], plan.argv.slice(1), {
    cwd,
    env: plan.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  const windows = process.platform === "win32";
  const ended = (): boolean =>
    child.exitCode !== null || child.signalCode !== null;
  const group =
    windows || child.pid === undefined ? null : processGroup(child.pid, ended);
  let watch: NodeJS.Timeout | undefined;
  let released = false;
  child.on("exit", () => {
    if (group === null || released || !group.alive()) return;
    watch = setInterval(() => {
      if (!group.alive()) clearInterval(watch);
    }, WATCH_MS);
  });
  return {
    pid: child.pid,
    onStdout: (handler) => child.stdout?.on("data", handler),
    onStderr: (handler) => child.stderr?.on("data", handler),
    onClose: (handler) =>
      child.on("close", (code, signal) => handler(code, signal)),
    onSpawnError: (handler) => child.on("error", handler),
    killGroup: (signal) => {
      if (child.pid === undefined) return;
      if (group !== null) group.signal(signal);
      else if (!ended()) endWindowsTree(child.pid, signal === "SIGKILL");
    },
    groupAlive: () => {
      if (child.pid === undefined) return false;
      return group === null ? !ended() : group.alive();
    },
    release: () => {
      released = true;
      clearInterval(watch);
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
    },
  };
}

/** The program names per kind, in the order they are tried: opum-tasks,
 * otherwise quest; opum-context, otherwise lore. */
const PROGRAM_NAMES: Record<QuestionKind, readonly string[]> = {
  tasks: ["opum-tasks", "quest"],
  context: ["opum-context", "lore"],
  git: ["git"],
};

/** The record-store variables that would redirect a tool to other records. */
const TASK_STORE_NAMES = ["OPUM_TASKS_TASK_STORE", "QUEST_TASK_STORE"];

/** What every command gets, whatever the given environment says. */
const FORCED_VARIABLES: Readonly<Record<string, string>> = {
  GIT_NO_LAZY_FETCH: "1",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  OPUM_TASKS_AGENT_PLUGINS: "off",
  QUEST_AGENT_PLUGINS: "off",
};

/**
 * The environment of every command: the given one, without the task-store
 * variables and the redirecting Git variables, with the quiet-read switches
 * Git gets and the tools' agent-plugin discovery off, so a plugin can never
 * change what a read answers. On Windows a name counts in any spelling.
 * planStart then cleans the PATH itself.
 */
export function cleanEnvironment(
  source: StartEnvironment,
  platform: NodeJS.Platform = process.platform,
): StartEnvironment {
  const windows = platform === "win32";
  const clean: StartEnvironment = {};
  for (const [name, value] of Object.entries(source)) {
    const upper = name.toUpperCase();
    if (
      TASK_STORE_NAMES.includes(upper) ||
      isRedirectingGitVariable(name, platform) ||
      upper === "NODEFAULTCURRENTDIRECTORYINEXEPATH" ||
      (windows && Object.hasOwn(FORCED_VARIABLES, upper))
    )
      continue;
    clean[name] = value;
  }
  return Object.assign(clean, FORCED_VARIABLES);
}

function abortReason(signal: AbortSignal): unknown {
  const reason = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException("The operation was aborted.", "AbortError");
}

function stoppedError(): Error {
  return new Error("The tracker is stopping and asks no more questions.");
}

function questionKey(question: Question): string {
  return JSON.stringify([question.kind, question.id, question.args]);
}

export interface RunnerOptions {
  /** The project: nothing inside it may decide what starts. Null without one. */
  readonly project: string | null;
  readonly startFolder: string;
  readonly env?: StartEnvironment;
  /** At most this many commands at once; a further question waits. */
  readonly limit?: number;
  /** A command that runs longer is ended. */
  readonly timeoutMs?: number;
  /** Test seam: performs the start. Defaults to the real spawn. */
  readonly start?: StartCommand;
  /** Test seam: finds the program. Defaults to {@link planStart}. */
  readonly plan?: typeof planStart;
  /** Test seam: the clock for the timeouts. Defaults to a monotonic one. */
  readonly clock?: Clock;
}

export interface Runner {
  readonly ask: (question: Question, signal?: AbortSignal) => Promise<Answer>;
  /** Ends every running command and resolves once they are over. Whoever still
   * waits, and whoever asks afterwards, is rejected. */
  readonly stop: () => Promise<void>;
}

interface Waiter {
  readonly resolve: (answer: Answer) => void;
  readonly reject: (error: unknown) => void;
  readonly detach: () => void;
}

interface InFlight {
  readonly key: string;
  readonly question: Question;
  readonly waiters: Set<Waiter>;
  /** Aborted when nobody wants the answer any more. */
  readonly abandoned: AbortController;
  /** A command was started for it. */
  started: boolean;
  /** Resolves when nothing of this question runs any more. */
  done: Promise<void>;
}

/** How to start a question's program, without its arguments; or the answer,
 * where nothing may be started. */
type Planned = { readonly plan: StartPlan } | { readonly answer: Answer };

class CommandRunner implements Runner {
  readonly #project: string | null;
  readonly #startFolder: string;
  readonly #env: StartEnvironment;
  readonly #limit: number;
  readonly #timeoutMs: number;
  readonly #start: StartCommand;
  readonly #clock: Clock;
  readonly #findStart: typeof planStart;
  /** The one look for a program that is out, per kind. It may never return
   * (a drive that is gone), so no second one is started beside it. */
  readonly #planning = new Map<QuestionKind, Promise<Planned>>();
  #active = 0;
  #stopped = false;
  readonly #slotWaiters: Array<() => void> = [];
  /** The questions a new asker may join. */
  readonly #inflight = new Map<string, InFlight>();
  /** Every question that is not over, joinable or not. */
  readonly #entries = new Set<InFlight>();
  /** Commands being ended; an equal question starts only after them. */
  readonly #ending = new Map<string, Promise<void>>();

  constructor(options: RunnerOptions) {
    this.#project = options.project;
    this.#startFolder = options.startFolder;
    this.#env = options.env ?? process.env;
    this.#limit = options.limit ?? 6;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#start = options.start ?? startProcess;
    this.#clock = options.clock ?? monotonicClock;
    this.#findStart = options.plan ?? planStart;
  }

  ask(question: Question, signal?: AbortSignal): Promise<Answer> {
    if (this.#stopped) return Promise.reject(stoppedError());
    if (signal?.aborted === true) return Promise.reject(abortReason(signal));
    const key = questionKey(question);
    const running = this.#inflight.get(key);
    if (running !== undefined) return this.#wait(running, signal);
    const entry: InFlight = {
      key,
      question,
      waiters: new Set(),
      abandoned: new AbortController(),
      started: false,
      done: Promise.resolve(),
    };
    this.#inflight.set(key, entry);
    this.#entries.add(entry);
    const answer = this.#wait(entry, signal);
    entry.done = this.#run(entry).finally(() => {
      this.#entries.delete(entry);
      if (this.#ending.get(key) === entry.done) this.#ending.delete(key);
    });
    return answer;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    const open = [...this.#entries];
    for (const entry of open) {
      for (const waiter of entry.waiters) {
        waiter.detach();
        waiter.reject(stoppedError());
      }
      entry.waiters.clear();
      this.#abandon(entry);
    }
    await Promise.all(open.map((entry) => entry.done));
  }

  /** No new asker may join this question from now on. */
  #close(entry: InFlight): void {
    if (this.#inflight.get(entry.key) === entry) {
      this.#inflight.delete(entry.key);
    }
  }

  /** Nobody waits any more: the command, if one runs, is to be ended. */
  #abandon(entry: InFlight): void {
    this.#close(entry);
    if (entry.started) this.#ending.set(entry.key, entry.done);
    entry.abandoned.abort();
  }

  #wait(entry: InFlight, signal: AbortSignal | undefined): Promise<Answer> {
    return new Promise<Answer>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        detach: () => {
          signal?.removeEventListener("abort", onAbort);
        },
      };
      const onAbort = (): void => {
        waiter.detach();
        entry.waiters.delete(waiter);
        reject(abortReason(signal as AbortSignal));
        if (entry.waiters.size === 0) this.#abandon(entry);
      };
      entry.waiters.add(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  #takeSlot(): Promise<void> {
    if (this.#active < this.#limit) {
      this.#active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.#slotWaiters.push(resolve);
    });
  }

  #freeSlot(): void {
    const next = this.#slotWaiters.shift();
    if (next === undefined) {
      this.#active -= 1;
      return;
    }
    next();
  }

  /** The plan for one kind: the first of its programs that the start rule
   * allows. A missing program falls back to the next name; a refused one does
   * not. */
  async #findPlan(kind: QuestionKind): Promise<Planned> {
    const env = cleanEnvironment(this.#env);
    const names = PROGRAM_NAMES[kind];
    try {
      const options = {
        project: this.#project,
        startFolder: this.#startFolder,
        env,
      };
      for (const name of names) {
        try {
          return { plan: await this.#findStart(name, [], options) };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      for (const name of names) {
        if (await isRefusedProgram(name, options))
          return { answer: { kind: "only-in-project" } };
      }
      return { answer: { kind: "missing" } };
    } catch (error) {
      return { answer: this.#classify(error) };
    }
  }

  /** The plan, or null when it didn't come in time or nobody waits for it. */
  async #plan(entry: InFlight): Promise<Planned | null> {
    const { kind } = entry.question;
    let out = this.#planning.get(kind);
    if (out === undefined) {
      out = this.#findPlan(kind).finally(() => this.#planning.delete(kind));
      this.#planning.set(kind, out);
    }
    let found: Planned | null = null;
    const ended = out.then((planned) => {
      found = planned;
    });
    const abandoned = new Promise<void>((resolve) => {
      entry.abandoned.signal.addEventListener("abort", () => resolve(), {
        once: true,
      });
    });
    const deadline = this.#clock.now() + this.#timeoutMs;
    while (
      found === null &&
      !entry.abandoned.signal.aborted &&
      this.#clock.now() < deadline
    ) {
      const timer = new AbortController();
      await Promise.race([
        ended,
        abandoned,
        this.#clock.until(deadline, timer.signal),
      ]);
      timer.abort();
    }
    return found;
  }

  #classify(error: unknown): Answer {
    const refusal = startRefusal(error);
    if (refusal !== null) return { kind: "refused", reason: refusal };
    return {
      kind: "failed",
      exitCode: null,
      stderr: error instanceof Error ? error.message : String(error),
    };
  }

  async #run(entry: InFlight): Promise<void> {
    await this.#ending.get(entry.key);
    await this.#takeSlot();
    try {
      if (entry.abandoned.signal.aborted) return;
      const planned = await this.#plan(entry);
      if (entry.abandoned.signal.aborted) return;
      if (planned === null) {
        this.#settle(entry, { kind: "timed-out" });
        return;
      }
      if ("answer" in planned) {
        this.#settle(entry, planned.answer);
        return;
      }
      const { argv, env } = planned.plan;
      let child: StartedCommand;
      try {
        child = this.#start(
          { argv: [...argv, ...entry.question.args], env },
          this.#startFolder,
        );
      } catch (error) {
        this.#settle(entry, this.#classify(error));
        return;
      }
      entry.started = true;
      await this.#follow(entry, child);
    } finally {
      this.#freeSlot();
    }
  }

  /** Follows one started command to its answer or its end. */
  async #follow(entry: InFlight, child: StartedCommand): Promise<void> {
    const clock = this.#clock;
    const deadline = clock.now() + this.#timeoutMs;
    let closed = false;
    let ending = false;
    let stdout = "";
    let stderr = "";

    const over = new Promise<void>((resolve) => {
      const finish = (answer: Answer): void => {
        if (closed) return;
        closed = true;
        if (!ending) this.#settle(entry, answer);
        resolve();
      };
      child.onClose((code, signal) => {
        if (code === 0) finish({ kind: "ok", stdout });
        else
          finish({
            kind: "failed",
            exitCode: code,
            stderr:
              signal === null
                ? stderr
                : `${stderr}${stderr === "" ? "" : "\n"}ended by signal ${signal}`,
          });
      });
      child.onSpawnError((error) => {
        finish({ kind: "failed", exitCode: null, stderr: error.message });
      });
    });
    child.onStdout((chunk) => {
      stdout += chunk;
    });
    child.onStderr((chunk) => {
      stderr += chunk;
    });

    /** Waits for `time`, or for one of `others`; no timer is left behind. */
    const pause = async (
      time: number,
      others: readonly Promise<void>[],
    ): Promise<void> => {
      const timer = new AbortController();
      await Promise.race([...others, clock.until(time, timer.signal)]);
      timer.abort();
    };

    const abandoned = new Promise<void>((resolve) => {
      entry.abandoned.signal.addEventListener("abort", () => resolve(), {
        once: true,
      });
    });
    while (
      !closed &&
      !entry.abandoned.signal.aborted &&
      clock.now() < deadline
    ) {
      await pause(deadline, [over, abandoned]);
    }

    if (!closed) {
      ending = true;
      this.#close(entry);
      this.#ending.set(entry.key, entry.done);
      child.killGroup("SIGTERM");
      const graceEnd = clock.now() + GRACE_MS;
      // The output can close while something the command started still runs.
      while (clock.now() < graceEnd && (!closed || child.groupAlive())) {
        const step = Math.min(graceEnd, clock.now() + WATCH_MS);
        await pause(step, closed ? [] : [over]);
      }
      if (!closed || child.groupAlive()) child.killGroup("SIGKILL");
      // Not for `closed`: something out of reach may hold the output open.
      const forcedEnd = clock.now() + FORCED_MS;
      while (clock.now() < forcedEnd && child.groupAlive()) {
        await pause(Math.min(forcedEnd, clock.now() + WATCH_MS), []);
      }
      this.#settle(entry, { kind: "timed-out" });
    }
    child.release();
  }

  #settle(entry: InFlight, answer: Answer): void {
    this.#close(entry);
    for (const waiter of entry.waiters) {
      waiter.detach();
      waiter.resolve(answer);
    }
    entry.waiters.clear();
  }
}

export function createRunner(options: RunnerOptions): Runner {
  return new CommandRunner(options);
}
