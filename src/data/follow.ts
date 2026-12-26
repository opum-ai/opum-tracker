/**
 * data/follow.ts — the rules for following changes (spec section 4), as a pure
 * function: state, event and time in; state and actions out. It has no clock,
 * no timer and no file or process of its own.
 *
 * A round is: look at the file times, run the commands, look again. Its answers
 * are current only if both looks are equal. One round at a time, and at most one
 * starts per second.
 *
 * A look can't be cancelled and may never return (a drive that is gone). So only
 * one is ever out: no further one is asked for until it has returned, which is
 * also how a drive that comes back is noticed. Whoever does the looks sends the
 * result of every one, also after `cancel`.
 */
import type { FileTimes } from "./file-times.ts";

export const INTERVAL_MS = 1_000;
/** More than this without a quiet round: "Still changing". */
export const CHANGING_AFTER_MS = 5_000;
/** More than this without an answer free of errors: old. */
export const OLD_AFTER_MS = 10_000;

export type Look = "before" | "after";

export type RoundResult<A> =
  | { readonly ok: true; readonly answers: A }
  /** `final` is an error that needs no second look: a command that ran into
   * its time limit. */
  | {
      readonly ok: false;
      readonly reason: string;
      readonly final?: boolean;
    };

export type FollowEvent<A = unknown> =
  /** A page's connection opened or closed. */
  | { readonly type: "opened" }
  | { readonly type: "closed" }
  /** The time a `wake` asked for has passed. `reason` says why a round that is
   * still running has no answer, for the view that gets old now. */
  | { readonly type: "tick"; readonly reason?: string }
  | {
      readonly type: "looked";
      readonly round: number;
      readonly look: Look;
      readonly times: FileTimes;
    }
  | {
      readonly type: "look-failed";
      readonly round: number;
      readonly look: Look;
      readonly reason: string;
    }
  | {
      readonly type: "answered";
      readonly round: number;
      readonly result: RoundResult<A>;
    };

export type Action<A = unknown> =
  | { readonly type: "look"; readonly round: number; readonly look: Look }
  | { readonly type: "run"; readonly round: number }
  /** `changing` is the "Still changing" mark; without it the view is current. */
  | {
      readonly type: "publish";
      readonly answers: A;
      readonly changing: boolean;
    }
  /** The view shown as "unchecked" is current: the files are as they were. */
  | { readonly type: "current" }
  /** Keep the last view and mark it as old. */
  | { readonly type: "old"; readonly reason: string | null }
  /** Stop the timer and every command. */
  | { readonly type: "cancel" }
  /** Send `tick` after this long; it replaces any wake asked for before. */
  | { readonly type: "wake"; readonly afterMs: number };

interface Round<A> {
  readonly id: number;
  readonly began: number;
  readonly phase: "before" | "run" | "after";
  readonly times: FileTimes | null;
  readonly result: RoundResult<A> | null;
}

export interface FollowState<A = unknown> {
  readonly connections: number;
  /** The time of the last event. */
  readonly now: number;
  /** The number of the newest round; answers of an earlier one are ignored. */
  readonly lastRound: number;
  readonly round: Round<A> | null;
  readonly nextStart: number;
  /** The one look that hasn't returned, also from before the pages closed. */
  readonly lookOut: {
    readonly round: number;
    readonly look: Look;
    readonly since: number;
  } | null;
  /** The file times of the last current view. */
  readonly viewTimes: FileTimes | null;
  /**
   * "unchecked": pages were closed, so the view from before isn't known to be
   * current until the first round after that has ended. Don't show it as
   * current.
   */
  readonly mark: "current" | "unchecked" | "changing" | "old";
  readonly oldReason: string | null;
  /** Since when there has been no quiet round; null while the view is current. */
  readonly unsettledSince: number | null;
  /** When the last answer free of errors came. */
  readonly goodAt: number | null;
  /** The newest answers free of errors that haven't been published. */
  readonly waiting: { readonly answers: A } | null;
  /** An error seen once, with equal times. */
  readonly suspect: string | null;
  /** The newest error of any round, counted or not. */
  readonly lastError: string | null;
}

export function initialState<A = unknown>(): FollowState<A> {
  return {
    connections: 0,
    now: 0,
    lastRound: 0,
    round: null,
    nextStart: 0,
    lookOut: null,
    viewTimes: null,
    mark: "current",
    oldReason: null,
    unsettledSince: null,
    goodAt: null,
    waiting: null,
    suspect: null,
    lastError: null,
  };
}

/** Equal names, and for each the same time, size and file number. */
export function sameFileTimes(a: FileTimes, b: FileTimes): boolean {
  if (a.vanished || b.vanished || a.entries.size !== b.entries.size)
    return false;
  for (const [name, one] of a.entries) {
    const other = b.entries.get(name);
    if (
      other === undefined ||
      one.ns !== other.ns ||
      one.size !== other.size ||
      one.file !== other.file
    )
      return false;
  }
  return true;
}

type Draft<A> = { -readonly [K in keyof FollowState<A>]: FollowState<A>[K] };

/** A clock that jumped back moves every noted time with it. */
function setTime<A>(state: Draft<A>, now: number): void {
  const jump = Math.min(0, now - state.now);
  state.now = now;
  if (jump === 0) return;
  state.nextStart += jump;
  if (state.unsettledSince !== null) state.unsettledSince += jump;
  if (state.goodAt !== null) state.goodAt += jump;
  if (state.round !== null)
    state.round = { ...state.round, began: state.round.began + jump };
  if (state.lookOut !== null)
    state.lookOut = { ...state.lookOut, since: state.lookOut.since + jump };
}

function markOld<A>(
  state: Draft<A>,
  reason: string | null,
  actions: Action<A>[],
): void {
  if (state.mark === "old" && state.oldReason === reason) return;
  state.mark = "old";
  state.oldReason = reason;
  actions.push({ type: "old", reason });
}

/** Both looks of a round are in, or one of them failed. */
function finish<A>(
  state: Draft<A>,
  round: Round<A>,
  quiet: boolean,
  error: string | null,
  actions: Action<A>[],
): void {
  const { result, times } = round;
  state.round = null;
  state.nextStart = round.began + INTERVAL_MS;
  if (result?.ok) state.goodAt = state.now;
  if (error !== null) state.lastError = error;

  if (!quiet) {
    // Something changed meanwhile: an error says nothing, answers may wait.
    state.suspect = null;
    if (result?.ok) state.waiting = { answers: result.answers };
    return;
  }
  if (error !== null) {
    if (state.suspect === error) {
      state.waiting = null;
      markOld(state, error, actions);
    }
    state.suspect = error;
    state.nextStart = state.now + INTERVAL_MS;
    return;
  }
  if (result?.ok) {
    state.viewTimes = times;
    state.mark = "current";
    state.oldReason = null;
    state.unsettledSince = null;
    state.waiting = null;
    state.suspect = null;
    state.lastError = null;
    actions.push({
      type: "publish",
      answers: result.answers,
      changing: false,
    });
  }
}

function looked<A>(
  state: Draft<A>,
  event: Extract<FollowEvent<A>, { type: "looked" | "look-failed" }>,
  actions: Action<A>[],
): void {
  const out = state.lookOut;
  if (out?.round !== event.round || out.look !== event.look) return;
  state.lookOut = null;
  const round = state.round;
  if (round?.id !== event.round || round.phase !== event.look) return;

  if (state.now - out.since > OLD_AFTER_MS) {
    // Too late to say anything about now: look again.
    state.unsettledSince ??= round.began;
    state.round = null;
    state.nextStart = state.now;
    return;
  }
  if (event.type === "look-failed") {
    // Without times there is nothing to compare: the error stands as it is.
    state.unsettledSince ??= state.now;
    finish(state, round, true, event.reason, actions);
    return;
  }
  if (event.look === "after") {
    const quiet =
      round.times !== null && sameFileTimes(round.times, event.times);
    const error =
      round.result !== null && !round.result.ok ? round.result.reason : null;
    finish(state, round, quiet, error, actions);
    return;
  }
  const needed =
    state.viewTimes === null ||
    state.mark === "changing" ||
    state.mark === "old" ||
    state.unsettledSince !== null ||
    !sameFileTimes(state.viewTimes, event.times);
  if (!needed) {
    state.round = null;
    state.nextStart = round.began + INTERVAL_MS;
    if (state.mark === "unchecked") {
      state.mark = "current";
      actions.push({ type: "current" });
    }
    return;
  }
  state.unsettledSince ??= state.now;
  state.round = { ...round, phase: "run", times: event.times };
  actions.push({ type: "run", round: round.id });
}

/**
 * Since when the limits count. A first look that hasn't returned counts from
 * the start of its round: nothing is known to be quiet since then.
 */
function countsFrom<A>(state: Draft<A>): number | null {
  if (state.unsettledSince !== null) return state.unsettledSince;
  return state.round?.phase === "before" ? state.round.began : null;
}

/** The two limits of time, which hold whether or not a round is running. */
function applyLimits<A>(
  state: Draft<A>,
  hung: string | undefined,
  actions: Action<A>[],
): void {
  const from = countsFrom(state);
  if (from === null) return;
  const quietFor = state.now - from;
  if (quietFor > CHANGING_AFTER_MS && state.waiting !== null) {
    actions.push({
      type: "publish",
      answers: state.waiting.answers,
      changing: true,
    });
    state.waiting = null;
    state.mark = "changing";
    state.oldReason = null;
  }
  const since = Math.max(from, state.goodAt ?? 0);
  if (state.now - since > OLD_AFTER_MS && state.mark !== "old") {
    state.unsettledSince = from;
    markOld(state, hung ?? state.lastError, actions);
  }
}

/** How long until the next wake; there is always one while a page is open. */
function wakeAfter<A>(state: Draft<A>): number {
  const due: number[] = [];
  if (state.round === null) due.push(state.nextStart);
  const from = countsFrom(state);
  if (from !== null) {
    // One millisecond after a limit, because it has to be passed.
    if (state.waiting !== null) due.push(from + CHANGING_AFTER_MS + 1);
    if (state.mark !== "old") {
      const since = Math.max(from, state.goodAt ?? 0);
      due.push(since + OLD_AFTER_MS + 1);
    }
  }
  return due.length === 0
    ? INTERVAL_MS
    : Math.max(0, Math.min(...due) - state.now);
}

export function next<A = unknown>(
  state: FollowState<A>,
  event: FollowEvent<A>,
  now: number,
): { state: FollowState<A>; actions: readonly Action<A>[] } {
  const draft: Draft<A> = { ...state };
  const actions: Action<A>[] = [];
  setTime(draft, now);

  switch (event.type) {
    case "opened":
      draft.connections += 1;
      if (draft.connections !== 1) break;
      // The first page: look at once.
      draft.nextStart = now;
      // Nothing was looked at since the pages closed.
      if (draft.mark === "current" && draft.viewTimes !== null)
        draft.mark = "unchecked";
      break;
    case "closed":
      if (draft.connections === 0) break;
      draft.connections -= 1;
      if (draft.connections === 0) {
        draft.round = null;
        draft.unsettledSince = null;
        draft.goodAt = null;
        draft.waiting = null;
        draft.suspect = null;
        draft.lastError = null;
        return { state: draft, actions: [{ type: "cancel" }] };
      }
      break;
    case "tick":
      break;
    case "looked":
    case "look-failed":
      looked(draft, event, actions);
      break;
    case "answered": {
      const round = draft.round;
      if (round?.id !== event.round || round.phase !== "run") break;
      draft.round = { ...round, phase: "after", result: event.result };
      // Shown at once: waiting for a second round would take as long again.
      if (!event.result.ok && event.result.final === true) {
        draft.lastError = event.result.reason;
        draft.waiting = null;
        markOld(draft, event.result.reason, actions);
      }
      break;
    }
  }

  // Without a page: no looks, no commands, no timer.
  if (draft.connections === 0) return { state: draft, actions: [] };

  applyLimits(draft, event.type === "tick" ? event.reason : undefined, actions);
  if (draft.round === null && draft.now >= draft.nextStart) {
    draft.lastRound += 1;
    draft.round = {
      id: draft.lastRound,
      began: now,
      phase: "before",
      times: null,
      result: null,
    };
  }
  // A round that needs a look asks for it once no other is out.
  const round = draft.round;
  if (round !== null && round.phase !== "run" && draft.lookOut === null) {
    draft.lookOut = { round: round.id, look: round.phase, since: now };
    actions.push({ type: "look", round: round.id, look: round.phase });
  }
  actions.push({ type: "wake", afterMs: wakeAfter(draft) });
  return { state: draft, actions };
}
