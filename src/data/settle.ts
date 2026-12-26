/**
 * data/settle.ts — one set of answers for `--json` and for the first view at
 * the start, by the rules the page follows (src/data/follow.ts): file times,
 * commands, file times again. Something changed meanwhile: again. An error
 * counts only at the second look. Here are only the file times, the commands
 * and the timers the rules ask for, until there is one answer.
 *
 * A quiet project costs the two looks and nothing else.
 */
import type { FileTimes } from "./file-times.ts";
import {
  type Action,
  type FollowEvent,
  type FollowState,
  initialState,
  next,
  OLD_AFTER_MS,
} from "./follow.ts";
import { type LiveClock, monotonicClock } from "./live.ts";
import {
  type Asking,
  isTimeLimit,
  type ReadResult,
  SENTENCES,
} from "./read-once.ts";

/** How long the disk may still take once the time is up. */
const LAST_LOOK_MS = 1_000;

/** The limit over everything. A command that is out then is waited for. */
const LIMIT_MS = 25_000;

export interface SettleOptions {
  /** One round of questions; aborting ends its commands. */
  readonly read: (signal: AbortSignal, asking: Asking) => Promise<ReadResult>;
  readonly readTimes: () => Promise<FileTimes>;
  readonly clock?: LiveClock;
  /** Aborting ends everything, and the promise rejects. */
  readonly signal?: AbortSignal;
  /** Only for the test that shows why the second look at the file times is
   * needed. Not an option of the program. */
  readonly verify?: boolean;
}

export interface Settled {
  readonly result: ReadResult;
  /** The answers are the newest ones, not ones of a quiet round. */
  readonly incomplete: boolean;
}

type Answers = Extract<ReadResult, { ok: true }>;

/** What a round ended with, if not with answers. */
type Failure = { readonly result: ReadResult } | { readonly error: unknown };

export function readSettled(options: SettleOptions): Promise<Settled> {
  const clock = options.clock ?? monotonicClock;
  const ended = new AbortController();

  return new Promise((resolve, reject) => {
    let state: FollowState<Answers> = initialState();
    const queue: FollowEvent<Answers>[] = [];
    let dispatching = false;
    let done = false;
    let overdue = false;
    let beforeTimes: FileTimes | null = null;
    /** The answers of the round that is running, not yet judged. */
    let latest: Answers | null = null;
    /** The newest answers of a round that has ended. */
    let newest: Answers | null = null;
    let failure: Failure | null = null;
    let dropWake = (): void => {};
    let dropDeadline = (): void => {};
    let dropLimit = (): void => {};
    let dropLast = (): void => {};
    let pastLimit = false;
    /** Commands that are out. */
    let commands = 0;

    const finish = (): boolean => {
      if (done) return false;
      done = true;
      dropWake();
      dropDeadline();
      dropLimit();
      dropLast();
      options.signal?.removeEventListener("abort", onAbort);
      ended.abort();
      return true;
    };
    const give = (result: ReadResult, incomplete: boolean): void => {
      if (finish()) resolve({ result, incomplete });
    };
    const fail = (why: Failure): void => {
      if ("result" in why) give(why.result, false);
      else if (finish()) reject(why.error);
    };
    const onAbort = (): void => {
      if (finish()) reject(new Error("The tracker is stopping."));
    };

    /** The time is up: the newest answers, or else the error there is. */
    const settleLate = (): void => {
      if (newest !== null) give(newest, true);
      else if (failure !== null) fail(failure);
    };

    const send = (event: FollowEvent<Answers>): void => {
      if (!done) dispatch(event);
    };

    /** The disk gets a last moment: then what there is. */
    const lastLook = (): void => {
      dropLast();
      dropLast = clock.wake(LAST_LOOK_MS, () => {
        const answers = latest ?? newest;
        if (answers !== null) give(answers, true);
        else if (failure !== null) fail(failure);
        // A look that doesn't return: the commands without it.
        else
          options.read(ended.signal, asking).then(
            (found) => give(found, found.ok),
            (error: unknown) => fail({ error }),
          );
      });
    };

    /** At the limit, with no command out, it is the disk that didn't answer. */
    const noDisk = (): void => {
      const answers = latest ?? newest;
      if (answers !== null) give(answers, true);
      else give({ ok: false, sentence: SENTENCES.noDisk }, false);
    };

    const asking: Asking = () => {
      commands += 1;
      // Past the limit, a command that is out has its own.
      if (pastLimit) dropLast();
      return () => {
        commands -= 1;
        if (!pastLimit || commands > 0 || done) return;
        dropLast();
        dropLast = clock.wake(LAST_LOOK_MS, noDisk);
      };
    };

    const perform = (action: Action<Answers>): void => {
      switch (action.type) {
        case "look": {
          const { round, look } = action;
          const times =
            options.verify === false && look === "after" && beforeTimes !== null
              ? Promise.resolve(beforeTimes)
              : options.readTimes();
          times.then(
            (found) => {
              if (look === "before") beforeTimes = found;
              send({ type: "looked", round, look, times: found });
            },
            (error: unknown) => {
              const sentence =
                error instanceof Error ? error.message : String(error);
              failure = { result: { ok: false, sentence } };
              send({ type: "look-failed", round, look, reason: sentence });
            },
          );
          break;
        }
        case "run": {
          const { round } = action;
          latest = null;
          options.read(ended.signal, asking).then(
            (result) => {
              if (done) return;
              // Waited for past the limit: no further look at the disk.
              if (pastLimit) {
                give(result, result.ok);
                return;
              }
              if (result.ok) latest = result;
              else failure = { result };
              send({
                type: "answered",
                round,
                result: result.ok
                  ? { ok: true, answers: result }
                  : {
                      ok: false,
                      reason: result.sentence,
                      final: isTimeLimit(result.sentence),
                    },
              });
              // The commands have ended late: so long for the look that follows.
              if (overdue && !done) lastLook();
            },
            (error: unknown) => {
              if (done) return;
              failure = { error };
              if (pastLimit) {
                fail(failure);
                return;
              }
              send({
                type: "answered",
                round,
                result: { ok: false, reason: String(error) },
              });
              if (overdue && !done) lastLook();
            },
          );
          break;
        }
        case "publish":
          // A view that is still changing is not the one asked for.
          if (!action.changing) give(action.answers, false);
          break;
        case "old":
          // Without a reason it is only the time, which has its own timer.
          if (action.reason !== null && failure !== null) fail(failure);
          break;
        case "wake":
          dropWake();
          dropWake = clock.wake(action.afterMs, () => send({ type: "tick" }));
          break;
      }
    };

    const dispatch = (event: FollowEvent<Answers>): void => {
      queue.push(event);
      if (dispatching) return;
      dispatching = true;
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        const running = state.round;
        const result = next(state, item, clock.now());
        state = result.state;
        const over = running !== null && state.round?.id !== running.id;
        if (over && latest !== null) newest = latest;
        for (const action of result.actions) if (!done) perform(action);
        if (over && overdue) settleLate();
      }
      dispatching = false;
    };

    if (options.signal?.aborted === true) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    dropDeadline = clock.wake(OLD_AFTER_MS, () => {
      overdue = true;
      settleLate();
      if (done) return;
      // Commands have a time limit of their own: their end is waited for.
      if (state.round?.phase !== "run") lastLook();
    });
    dropLimit = clock.wake(LIMIT_MS, () => {
      pastLimit = true;
      dropLast();
      if (commands === 0) noDisk();
    });
    dispatch({ type: "opened" });
  });
}
