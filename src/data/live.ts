/**
 * data/live.ts — follows the project while a page is open. The rules are those
 * of src/data/follow.ts; here are only the file times, the commands and the
 * timers they ask for.
 *
 * Branches, worktrees, tags and package.json change no record file, so they
 * have a look of their own, once a second. Without a page there is no look, no
 * command and no timer.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";

import {
  type CurrentRelease,
  releaseFrom,
} from "../application/current-release.ts";
import { readRepositoryName } from "../application/repository.ts";
import type { DataDirectoryKind } from "../domain/data-directory.ts";
import { buildView, type View } from "../model/view.ts";
import { removeAddresses } from "./addresses.ts";
import { COMMANDS } from "./commands.ts";
import { type FileTimes, readFileTimes } from "./file-times.ts";
import {
  type Action,
  type FollowEvent,
  type FollowState,
  initialState,
  INTERVAL_MS,
  next,
  OLD_AFTER_MS,
} from "./follow.ts";
import { folderSource, watchedTimes } from "./project-folder.ts";
import {
  isTimeLimit,
  type ReadResult,
  readOnce,
  readTags,
  SENTENCES,
} from "./read-once.ts";
import type { Answer, Runner } from "./run-command.ts";
import type { StartEnvironment } from "./start-program.ts";

export interface LiveClock {
  /** Milliseconds from a fixed point; never goes back. */
  readonly now: () => number;
  /** Runs `run` after `afterMs`; the result takes that back. */
  readonly wake: (afterMs: number, run: () => void) => () => void;
}

export const monotonicClock: LiveClock = {
  now: () => performance.now(),
  wake: (afterMs, run) => {
    const timer = setTimeout(run, afterMs);
    return () => clearTimeout(timer);
  },
};

/** What the page is given. */
export interface LiveView {
  /** Goes up with every change. */
  readonly number: number;
  /** When this number was given, ISO 8601; null before the first one. */
  readonly at: string | null;
  readonly state: "loading" | "current" | "changing" | "old";
  /** Why the view is old, when something said why. */
  readonly reason: string | null;
  readonly repository: string | null;
  readonly kind: DataDirectoryKind | null;
  readonly release: CurrentRelease | null;
  /** Local branches and worktrees; null where Git gave no list. */
  readonly elsewhere: {
    readonly branches: number | null;
    readonly worktrees: number | null;
  };
  readonly view: View | null;
}

export interface LiveOptions {
  readonly startFolder: string;
  readonly runner: Runner;
  readonly env?: StartEnvironment;
  readonly readTimes?: (root: string) => Promise<FileTimes>;
  /** What the look at package.json gives: anything that changes with it. */
  readonly lookAtPackage?: (root: string) => Promise<string>;
  readonly clock?: LiveClock;
  /** Only for the test that shows why the second look at the file times is
   * needed. Not an option of the program. */
  readonly verify?: boolean;
  /** Where a warning goes; each one once until another comes. */
  readonly warn?: (line: string) => void;
}

export interface Live {
  readonly current: () => LiveView;
  /** A page is open until the result is called. The listener gets the number
   * after each change. */
  readonly subscribe: (listener: (number: number) => void) => () => void;
  /** The view once it has been looked at; counts as an open page until then. */
  readonly ready: (signal?: AbortSignal) => Promise<LiveView>;
  /** Ends every look, timer and command; nothing starts afterwards. */
  readonly stop: () => Promise<void>;
}

interface Answered {
  readonly read: Extract<ReadResult, { ok: true }>;
  readonly repository: string;
}

interface Side {
  readonly root: string;
  readonly release: CurrentRelease;
  readonly elsewhere: LiveView["elsewhere"];
}

interface Waiter {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

function lines(answer: Answer): number | null {
  if (answer.kind !== "ok") return null;
  return answer.stdout.split("\n").filter((line) => line !== "").length;
}

function packageFacts(root: string): Promise<string> {
  return stat(join(root, "package.json"), { bigint: true }).then(
    (facts) => `${facts.mtimeNs} ${facts.size} ${facts.ino}`,
    (error: NodeJS.ErrnoException) => String(error.code),
  );
}

function reasonOf(error: unknown): string {
  return removeAddresses(
    error instanceof Error ? error.message : String(error),
  );
}

export function createLive(options: LiveOptions): Live {
  const { startFolder, runner } = options;
  const clock = options.clock ?? monotonicClock;
  const readTimes =
    options.readTimes ?? ((root: string) => readFileTimes(root));
  const warn = options.warn ?? ((line: string) => console.error(line));
  const lookAtPackage = options.lookAtPackage ?? packageFacts;

  let state: FollowState<Answered> = initialState();
  const queue: FollowEvent<Answered>[] = [];
  let dispatching = false;
  let stopped = false;
  /** Aborted when the last page closes. */
  let open = new AbortController();
  let dropWake = (): void => {};
  let dropSide = (): void => {};
  let dropLate = (): void => {};
  let dropOld = (): void => {};
  /** The one look beside the records that is out, also from before the pages
   * closed: it may never return, so none is started beside it. */
  let sideOut: {
    readonly signal: AbortSignal;
    readonly ended: Promise<void>;
  } | null = null;
  /** The reading of the round before; the next one waits for it. */
  let lastRead: Promise<unknown> = Promise.resolve();
  let beforeTimes: FileTimes | null = null;
  const folders = folderSource(startFolder);

  let answered: Answered | null = null;
  let side: Side | null = null;
  let sideSignature = "";
  let number = 0;
  let at: string | null = null;
  let changed = false;
  /** A round and a side look have ended since the first page opened. */
  let roundDone = false;
  let sideDone = false;
  let lastWarning = "";

  const listeners = new Set<(number: number) => void>();
  const waiters = new Set<Waiter>();

  /** Each question that is out: since when, and what to say if it hangs. */
  const unanswered = new Set<{
    readonly since: number;
    readonly sentence: string;
  }>();
  const asking: Runner = {
    ask: (question, signal) => {
      const sentence =
        question.kind === "git" ? SENTENCES.gitTimedOut : SENTENCES.timedOut;
      const one = { since: clock.now(), sentence };
      unanswered.add(one);
      return runner.ask(question, signal).finally(() => unanswered.delete(one));
    },
    stop: () => runner.stop(),
  };

  /** A question out for nearly the whole limit is why the view gets old now.
   * A second less than the limit, as a command starts a little after its
   * round. */
  const tick = (): FollowEvent<Answered> => {
    const limit = clock.now() - (OLD_AFTER_MS - 1_000);
    const hung = [...unanswered].find((one) => one.since <= limit);
    return hung === undefined
      ? { type: "tick" }
      : { type: "tick", reason: hung.sentence };
  };

  const warnOnce = (line: string): void => {
    if (line === lastWarning) return;
    lastWarning = line;
    warn(line);
  };

  const bump = (): void => {
    number += 1;
    at = new Date().toISOString();
    changed = true;
  };

  /** Tell the listeners and whoever waits, once the state is settled. */
  const announce = (): void => {
    if (changed) {
      changed = false;
      for (const listener of [...listeners]) listener(number);
    }
    if (roundDone && sideDone)
      for (const waiter of [...waiters]) waiter.resolve();
  };

  const readAnswers = async (signal: AbortSignal) => {
    const read = await readOnce(startFolder, asking, {
      signal,
      folders,
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    if (!read.ok)
      return {
        ok: false as const,
        reason: read.sentence,
        final: isTimeLimit(read.sentence),
      };
    const repository = await readRepositoryName(read.root, read.dataDirectory);
    return { ok: true as const, answers: { read, repository } };
  };

  /** One reading of the disk at a time, also over closed and opened pages: one
   * that never returns is not joined by another. */
  const readRound = (signal: AbortSignal) => {
    const read = lastRead.then(() => {
      signal.throwIfAborted();
      return readAnswers(signal);
    });
    lastRead = read.catch(() => {});
    return read;
  };

  const perform = (action: Action<Answered>): void => {
    const { signal } = open;
    const send = (event: FollowEvent<Answered>): void => {
      if (!signal.aborted) dispatch(event);
    };
    // Every look's result goes back, also after `cancel`: a look can't be
    // ended, and no further one is asked for while it is out.
    const sendLook = (event: FollowEvent<Answered>): void => {
      if (!stopped) dispatch(event);
    };
    switch (action.type) {
      case "look": {
        const { round, look } = action;
        const times =
          options.verify === false && look === "after" && beforeTimes !== null
            ? Promise.resolve(beforeTimes)
            : folders
                .forLook(asking, signal)
                .then((folder) => watchedTimes(startFolder, folder, readTimes));
        times.then(
          (found) => {
            if (look === "before") beforeTimes = found;
            sendLook({ type: "looked", round, look, times: found });
          },
          (error: unknown) =>
            sendLook({
              type: "look-failed",
              round,
              look,
              reason: reasonOf(error),
            }),
        );
        break;
      }
      case "run": {
        const { round } = action;
        readRound(signal).then(
          (result) => send({ type: "answered", round, result }),
          (error: unknown) =>
            send({
              type: "answered",
              round,
              result: { ok: false, reason: reasonOf(error) },
            }),
        );
        break;
      }
      case "publish":
        answered = action.answers;
        bump();
        break;
      case "old":
        bump();
        break;
      case "current":
        // The view is the one the number already stands for.
        break;
      case "cancel":
        open.abort();
        open = new AbortController();
        folders.forget();
        dropWake();
        dropSide();
        dropLate();
        dropOld();
        roundDone = false;
        sideDone = false;
        break;
      case "wake":
        dropWake();
        dropWake = clock.wake(action.afterMs, () => dispatch(tick()));
        break;
    }
  };

  const dispatch = (event: FollowEvent<Answered>): void => {
    queue.push(event);
    if (dispatching) return;
    dispatching = true;
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      const running = state.round?.id;
      const result = next(state, item, clock.now());
      state = result.state;
      for (const action of result.actions) {
        perform(action);
        if (
          action.type === "publish" ||
          action.type === "old" ||
          action.type === "current"
        )
          roundDone = true;
      }
      // A round that found nothing new ends without an action. A view that is
      // still unchecked is never handed out.
      if (
        running !== undefined &&
        state.connections > 0 &&
        state.round?.id !== running &&
        state.mark !== "unchecked" &&
        (state.unsettledSince === null || state.mark !== "current")
      )
        roundDone = true;
    }
    dispatching = false;
    announce();
  };

  const lookAside = async (signal: AbortSignal): Promise<void> => {
    const { root } = await folders.forLook(asking, signal);
    const [tags, branches, worktrees, manifest] = await Promise.all([
      readTags(root, runner, signal),
      runner.ask(COMMANDS.branchList(), signal),
      runner.ask(COMMANDS.worktreeList(), signal),
      lookAtPackage(root),
    ]);
    const signature = JSON.stringify([
      root,
      tags.output,
      branches.kind === "ok" ? branches.stdout : branches.kind,
      worktrees.kind === "ok" ? worktrees.stdout : worktrees.kind,
      manifest,
    ]);
    if (signature === sideSignature) return;
    const release = await releaseFrom(root, tags.output, { warn: warnOnce });
    if (signal.aborted) return;
    sideSignature = signature;
    side = {
      root,
      release,
      elsewhere: { branches: lines(branches), worktrees: lines(worktrees) },
    };
    // Before the first answers there is no view that could have changed.
    if (answered !== null) bump();
  };

  const startSide = (): void => {
    const { signal } = open;
    const again = (began: number): void => {
      if (signal.aborted) return;
      sideDone = true;
      announce();
      const wait = Math.max(0, began + INTERVAL_MS - clock.now());
      dropSide = clock.wake(wait, look);
    };
    const look = (): void => {
      if (signal.aborted) return;
      const began = clock.now();
      sideOut ??= {
        signal,
        ended: lookAside(signal)
          .catch((error: unknown) => {
            if (!signal.aborted) warnOnce(`opum-tracker: ${reasonOf(error)}`);
          })
          .then(() => {
            sideOut = null;
          }),
      };
      const out = sideOut;
      // A look that doesn't return doesn't hold the view back for ever.
      dropLate = clock.wake(OLD_AFTER_MS, () => {
        if (signal.aborted) return;
        sideDone = true;
        announce();
      });
      out.ended.then(() => {
        if (signal.aborted) return;
        dropLate();
        // One from before the pages closed says nothing about now.
        if (out.signal === signal) again(began);
        else look();
      });
    };
    look();
  };

  const current = (): LiveView => {
    // After the pages were closed, the view from before counts as not there
    // until it has been looked at again.
    const shown = state.mark === "unchecked" ? null : answered;
    // Never one folder's release beside another's records.
    const beside =
      answered === null || side?.root === answered.read.root ? side : null;
    return {
      number,
      at,
      state:
        state.mark === "old"
          ? "old"
          : state.mark === "unchecked" || shown === null
            ? "loading"
            : state.mark,
      reason: state.mark === "old" ? state.oldReason : null,
      repository: answered?.repository ?? null,
      kind: answered?.read.kind ?? null,
      release: beside?.release ?? null,
      elsewhere: beside?.elsewhere ?? { branches: null, worktrees: null },
      view: shown === null ? null : buildView(shown.read.answers),
    };
  };

  const subscribe = (listener: (number: number) => void): (() => void) => {
    if (stopped) return () => {};
    // A function of its own, so that one listener may be added twice.
    const entry = (value: number): void => listener(value);
    listeners.add(entry);
    dispatch({ type: "opened" });
    if (state.connections === 1) {
      startSide();
      // A view that was old already isn't marked old again, so nothing else
      // says that the time for a round is up.
      if (state.mark === "old")
        dropOld = clock.wake(OLD_AFTER_MS, () => {
          roundDone = true;
          announce();
        });
    }
    return () => {
      if (!listeners.delete(entry)) return;
      dispatch({ type: "closed" });
    };
  };

  const ready = (signal?: AbortSignal): Promise<LiveView> =>
    new Promise((resolve, reject) => {
      if (stopped || signal?.aborted === true) {
        reject(new Error("Nobody waits for this view."));
        return;
      }
      let close = (): void => {};
      const done = (): void => {
        waiters.delete(waiter);
        signal?.removeEventListener("abort", onAbort);
        close();
      };
      const waiter: Waiter = {
        resolve: () => {
          const view = current();
          done();
          resolve(view);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      };
      const onAbort = (): void =>
        waiter.reject(new Error("Nobody waits for this view."));
      signal?.addEventListener("abort", onAbort, { once: true });
      close = subscribe(() => {});
      waiters.add(waiter);
      announce();
    });

  const stop = async (): Promise<void> => {
    stopped = true;
    for (const waiter of [...waiters])
      waiter.reject(new Error("The tracker is stopping."));
    listeners.clear();
    open.abort();
    dropWake();
    dropSide();
    dropLate();
    dropOld();
    await runner.stop();
  };

  return { current, subscribe, ready, stop };
}
