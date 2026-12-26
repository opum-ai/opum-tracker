// OTRK-18: the rules for following changes, with invented times. Nothing here
// waits, reads a file or starts a program.
import { describe, expect, it } from "vitest";

import type { FileTimes } from "../src/data/file-times.ts";
import {
  type Action,
  type FollowEvent,
  initialState,
  next,
  sameFileTimes,
} from "../src/data/follow.ts";

function times(version: number, vanished = false): FileTimes {
  return {
    entries: new Map([
      ["x/DEM-1.json", { ns: BigInt(version), size: 1n, file: 1n }],
    ]),
    vanished,
  };
}

/** Drives `next` and keeps the state. */
function follower() {
  let state = initialState<string>();
  const send = (
    event: FollowEvent<string>,
    now: number,
  ): readonly Action<string>[] => {
    const result = next(state, event, now);
    state = result.state;
    return result.actions.filter((action) => action.type !== "wake");
  };
  const wake = (event: FollowEvent<string>, now: number) => {
    const result = next(state, event, now);
    state = result.state;
    return result.actions.find((action) => action.type === "wake");
  };
  const round = () => state.round?.id ?? state.lastRound;
  const look = (
    which: "before" | "after",
    version: number,
    now: number,
    id = round(),
  ) =>
    send(
      { type: "looked", round: id, look: which, times: times(version) },
      now,
    );
  const answer = (value: string, now: number, id = round()) =>
    send(
      { type: "answered", round: id, result: { ok: true, answers: value } },
      now,
    );
  const fail = (reason: string, now: number) =>
    send(
      { type: "answered", round: round(), result: { ok: false, reason } },
      now,
    );
  /** One whole round at `now`: opened or due, both looks and the answer. */
  const full = (
    now: number,
    before: number,
    after: number,
    outcome: { answers: string } | { reason: string },
  ) => {
    if (state.round === null) send({ type: "tick" }, now);
    const first = look("before", before, now);
    if (!first.some((action) => action.type === "run")) return first;
    if ("answers" in outcome) answer(outcome.answers, now);
    else fail(outcome.reason, now);
    return look("after", after, now);
  };
  return {
    send,
    wake,
    look,
    answer,
    fail,
    full,
    round,
    state: () => state,
  };
}

/** A page is open and the first view, "first", is current. */
function settled() {
  const f = follower();
  f.send({ type: "opened" }, 0);
  f.full(0, 1, 1, { answers: "first" });
  return f;
}

const publish = (answers: string, changing = false) => ({
  type: "publish",
  answers,
  changing,
});

describe("a quiet round", () => {
  it("publishes when the times are equal before and after", () => {
    const f = follower();
    expect(f.send({ type: "opened" }, 0)).toEqual([
      { type: "look", round: 1, look: "before" },
    ]);
    expect(f.look("before", 1, 0)).toEqual([{ type: "run", round: 1 }]);
    expect(f.answer("first", 100)).toEqual([
      { type: "look", round: 1, look: "after" },
    ]);
    expect(f.look("after", 1, 101)).toEqual([publish("first")]);
    expect(f.state().mark).toBe("current");
  });

  it("looks once a second and runs nothing while nothing differs", () => {
    const f = settled();
    expect(f.send({ type: "tick" }, 999)).toEqual([]);
    expect(f.send({ type: "tick" }, 1_000)).toEqual([
      { type: "look", round: 2, look: "before" },
    ]);
    expect(f.look("before", 1, 1_002)).toEqual([]);
    expect(f.wake({ type: "tick" }, 1_002)).toEqual({
      type: "wake",
      afterMs: 998,
    });
  });
});

describe("times that differ", () => {
  it("start the next round a second after this one began", () => {
    const f = settled();
    expect(f.full(1_000, 2, 3, { answers: "half" })).toEqual([]);
    expect(f.send({ type: "tick" }, 1_999)).toEqual([]);
    expect(f.send({ type: "tick" }, 2_000)).toEqual([
      { type: "look", round: 3, look: "before" },
    ]);
  });

  it("start it at once after a round that took longer than that", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    f.answer("half", 2_500);
    expect(f.look("after", 3, 2_500)).toEqual([
      { type: "look", round: 3, look: "before" },
    ]);
  });

  it("count a file that vanished during a look as a difference", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    f.answer("half", 1_000);
    expect(
      f.send(
        {
          type: "looked",
          round: f.round(),
          look: "after",
          times: times(2, true),
        },
        1_000,
      ),
    ).toEqual([]);
  });
});

describe("an error with equal times", () => {
  it("is looked at again a second later, and then the view is old", () => {
    const f = settled();
    expect(f.full(1_000, 2, 2, { reason: "broken" })).toEqual([]);
    expect(f.send({ type: "tick" }, 1_999)).toEqual([]);
    expect(f.full(2_000, 2, 2, { reason: "broken" })).toEqual([
      { type: "old", reason: "broken" },
    ]);
    // Said once, however often it comes back.
    expect(f.full(3_000, 2, 2, { reason: "broken" })).toEqual([]);
  });

  it("waits a second from when the failed round ended", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    f.fail("broken", 1_800);
    expect(f.look("after", 2, 1_800)).toEqual([]);
    expect(f.send({ type: "tick" }, 2_799)).toEqual([]);
    expect(f.send({ type: "tick" }, 2_800)).toHaveLength(1);
  });

  it("causes nothing when the second look is fine", () => {
    const f = settled();
    f.full(1_000, 2, 2, { reason: "half a file" });
    expect(f.full(2_000, 3, 3, { answers: "whole" })).toEqual([
      publish("whole"),
    ]);
  });

  it("starts again for a different error", () => {
    const f = settled();
    f.full(1_000, 2, 2, { reason: "one" });
    expect(f.full(2_000, 2, 2, { reason: "two" })).toEqual([]);
    expect(f.full(3_000, 2, 2, { reason: "two" })).toEqual([
      { type: "old", reason: "two" },
    ]);
  });

  it("doesn't count while the times differ", () => {
    const f = settled();
    f.full(1_000, 2, 3, { reason: "broken" });
    expect(f.full(2_000, 3, 3, { reason: "broken" })).toEqual([]);
  });

  it("goes when the next round is quiet and fine", () => {
    const f = settled();
    f.full(1_000, 2, 2, { reason: "broken" });
    f.full(2_000, 2, 2, { reason: "broken" });
    expect(f.full(3_000, 3, 3, { answers: "repaired" })).toEqual([
      publish("repaired"),
    ]);
    expect(f.state().mark).toBe("current");
  });

  it("asks again although the files are as in the last view", () => {
    const f = settled();
    f.full(1_000, 2, 2, { reason: "broken" });
    expect(f.full(2_000, 1, 1, { answers: "as before" })).toEqual([
      publish("as before"),
    ]);
  });

  it("is also a folder that can't be looked at", () => {
    const f = settled();
    const failed = (now: number) => {
      f.send({ type: "tick" }, now);
      return f.send(
        {
          type: "look-failed",
          round: f.round(),
          look: "before",
          reason: "unreadable",
        },
        now,
      );
    };
    expect(failed(1_000)).toEqual([]);
    expect(failed(2_000)).toEqual([{ type: "old", reason: "unreadable" }]);
  });
});

describe("more than 5 seconds without a quiet round", () => {
  /** Rounds that are never quiet, from 1,000 to 5,000; unsettled at 1,000. */
  function restless() {
    const f = settled();
    for (let second = 1; second <= 5; second += 1) {
      const version = second * 2;
      f.full(second * 1_000, version, version + 1, {
        answers: `newest ${second}`,
      });
    }
    return f;
  }

  it("shows nothing new at 4,999 ms, nor at 5,000", () => {
    const f = restless();
    expect(f.send({ type: "tick" }, 5_999).map((a) => a.type)).not.toContain(
      "publish",
    );
    expect(f.state().mark).toBe("current");
    expect(f.send({ type: "tick" }, 6_000).map((a) => a.type)).not.toContain(
      "publish",
    );
  });

  it("shows the newest answers, still changing, at 5,001 ms", () => {
    const f = restless();
    expect(f.send({ type: "tick" }, 6_001)).toContainEqual(
      publish("newest 5", true),
    );
    expect(f.state().mark).toBe("changing");
  });

  it("asks to be woken for that moment", () => {
    const f = restless();
    f.send({ type: "tick" }, 6_000);
    expect(f.wake({ type: "tick" }, 6_000)).toEqual({
      type: "wake",
      afterMs: 1,
    });
  });

  it("goes on showing each newer answer, until a quiet round", () => {
    const f = restless();
    f.send({ type: "tick" }, 6_001);
    expect(f.full(6_002, 20, 21, { answers: "newer" })).toEqual([
      publish("newer", true),
    ]);
    expect(f.full(7_100, 22, 22, { answers: "quiet" })).toEqual([
      publish("quiet"),
    ]);
    expect(f.state().mark).toBe("current");
  });

  it("never shows answers that came with an error", () => {
    const f = settled();
    for (let second = 1; second <= 7; second += 1)
      expect(
        f.full(second * 1_000, second * 2, second * 2 + 1, {
          reason: "broken",
        }),
      ).not.toContainEqual(expect.objectContaining({ type: "publish" }));
  });
});

describe("10 seconds without an answer free of errors", () => {
  /** Every round fails while the files keep changing, from 1,000 on. */
  function failing() {
    const f = settled();
    for (let second = 1; second <= 10; second += 1)
      f.full(second * 1_000, second * 2, second * 2 + 1, { reason: "torn" });
    return f;
  }

  it("is not old after 10,000 ms", () => {
    const f = failing();
    f.send({ type: "tick" }, 11_000);
    expect(f.state().mark).toBe("current");
  });

  it("is old after 10,001 ms, with the newest error", () => {
    const f = failing();
    expect(f.send({ type: "tick" }, 11_001)).toContainEqual({
      type: "old",
      reason: "torn",
    });
  });

  it("is old when a command never answers, without a reason", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    expect(f.wake({ type: "tick" }, 1_000)).toEqual({
      type: "wake",
      afterMs: 10_001,
    });
    expect(f.send({ type: "tick" }, 11_001)).toEqual([
      { type: "old", reason: null },
    ]);
  });

  it("counts from the last good answer while the files keep changing", () => {
    const f = settled();
    f.full(1_000, 2, 3, { answers: "a" });
    f.full(9_000, 4, 5, { answers: "b" });
    f.send({ type: "tick" }, 19_000);
    expect(f.state().mark).toBe("changing");
    f.send({ type: "tick" }, 19_001);
    expect(f.state().mark).toBe("old");
  });

  it("isn't reached at once by a change after a long quiet time", () => {
    const f = settled();
    f.full(3_600_000, 2, 3, { answers: "later" });
    expect(f.state().mark).toBe("current");
  });
});

describe("a command at its time limit", () => {
  const hung = "no answer";

  it("makes the view old at once, with its reason", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    expect(
      f.send(
        {
          type: "answered",
          round: f.round(),
          result: { ok: false, reason: hung, final: true },
        },
        11_000,
      ),
    ).toEqual([
      { type: "old", reason: hung },
      { type: "look", round: 2, look: "after" },
    ]);
    // Said once: the look after it, quiet or not, adds nothing.
    expect(f.look("after", 3, 11_000)).not.toContainEqual(
      expect.objectContaining({ type: "old" }),
    );
  });

  it("gives its reason to the old of the limit that comes first", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    expect(f.send({ type: "tick", reason: hung }, 11_001)).toEqual([
      { type: "old", reason: hung },
    ]);
  });
});

describe("pages", () => {
  it("do nothing while none is open", () => {
    const f = follower();
    expect(f.send({ type: "tick" }, 0)).toEqual([]);
    expect(f.wake({ type: "tick" }, 1_000)).toBeUndefined();
  });

  it("cancel everything when the last one closes, and no sooner", () => {
    const f = settled();
    expect(f.send({ type: "opened" }, 100)).toEqual([]);
    expect(f.send({ type: "closed" }, 200)).toEqual([]);
    expect(f.send({ type: "closed" }, 300)).toEqual([{ type: "cancel" }]);
    expect(f.send({ type: "tick" }, 60_000)).toEqual([]);
    expect(f.wake({ type: "tick" }, 61_000)).toBeUndefined();
  });

  it("ignore a close that has no open", () => {
    const f = follower();
    expect(f.send({ type: "closed" }, 0)).toEqual([]);
    expect(f.send({ type: "opened" }, 1)).toHaveLength(1);
  });

  it("look at once when one opens again", () => {
    const f = settled();
    f.send({ type: "closed" }, 100);
    expect(f.send({ type: "opened" }, 150)).toEqual([
      { type: "look", round: 2, look: "before" },
    ]);
    expect(f.look("before", 1, 151)).toEqual([{ type: "current" }]);
    expect(f.state().mark).toBe("current");
  });

  it("don't have the view from before as current until a round has ended", () => {
    const f = settled();
    f.send({ type: "closed" }, 100);
    f.send({ type: "opened" }, 60_000);
    expect(f.state().mark).toBe("unchecked");
    expect(f.look("before", 2, 60_000)).toEqual([{ type: "run", round: 2 }]);
    f.answer("second", 60_100);
    expect(f.state().mark).toBe("unchecked");
    expect(f.look("after", 2, 60_100)).toEqual([publish("second")]);
    expect(f.state().mark).toBe("current");
  });

  it("ignore the answers of a round that was cancelled", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    const old = f.round();
    f.send({ type: "closed" }, 1_100);
    expect(f.answer("late", 1_200, old)).toEqual([]);
    f.send({ type: "opened" }, 1_300);
    f.look("before", 2, 1_300);
    expect(f.answer("late", 1_400, old)).toEqual([]);
    expect(f.look("after", 2, 1_400, old)).toEqual([]);
    expect(f.state().round?.phase).toBe("run");
  });

  it("ignore events that come out of their order", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    expect(f.answer("too early", 1_000)).toEqual([]);
    expect(f.look("after", 2, 1_000)).toEqual([]);
    expect(f.look("before", 2, 1_000)).toHaveLength(1);
    expect(f.look("before", 3, 1_000)).toEqual([]);
  });
});

describe("a look that never returns", () => {
  /** The view is current, and the look of 1,000 stays out. */
  function hanging() {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    return f;
  }

  it("makes the view old after 10 seconds from the start of its round", () => {
    const f = hanging();
    expect(f.wake({ type: "tick" }, 1_000)).toEqual({
      type: "wake",
      afterMs: 10_001,
    });
    expect(f.send({ type: "tick" }, 11_000)).toEqual([]);
    expect(f.send({ type: "tick" }, 11_001)).toEqual([
      { type: "old", reason: null },
    ]);
  });

  it("always leaves a next wake, and asks for no other look", () => {
    const f = hanging();
    for (let now = 11_001; now <= 60_001; now += 1_000) {
      expect(f.wake({ type: "tick" }, now)).toEqual({
        type: "wake",
        afterMs: 1_000,
      });
      expect(f.send({ type: "tick" }, now)).not.toContainEqual(
        expect.objectContaining({ type: "look" }),
      );
    }
  });

  it("is ignored when it returns late, and a new look is asked for", () => {
    const f = hanging();
    f.send({ type: "tick" }, 11_001);
    expect(f.look("before", 1, 60_000)).toEqual([
      { type: "look", round: 3, look: "before" },
    ]);
    expect(f.state().mark).toBe("old");
    expect(f.look("before", 1, 60_001)).toEqual([{ type: "run", round: 3 }]);
    f.answer("back", 60_001);
    expect(f.look("after", 1, 60_001)).toEqual([publish("back")]);
  });

  it("counts up to 10 seconds, and not a millisecond more", () => {
    const f = hanging();
    expect(f.look("before", 2, 11_000)).toEqual([{ type: "run", round: 2 }]);
    const late = hanging();
    expect(late.look("before", 2, 11_001)).toEqual([
      { type: "old", reason: null },
      { type: "look", round: 3, look: "before" },
    ]);
  });

  it("also after the commands, when it is the second look", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    f.answer("half", 2_000);
    expect(f.send({ type: "tick" }, 11_001)).toEqual([
      { type: "old", reason: null },
    ]);
    expect(f.look("after", 2, 12_001)).toEqual([
      { type: "look", round: 3, look: "before" },
    ]);
  });

  it("isn't followed by another when pages close and open again", () => {
    const f = hanging();
    f.send({ type: "closed" }, 1_100);
    expect(f.send({ type: "opened" }, 2_000)).toEqual([]);
    expect(f.state().mark).toBe("unchecked");
    expect(f.send({ type: "tick" }, 12_001)).toEqual([
      { type: "old", reason: null },
    ]);
    // The one from before returns: now this round looks.
    expect(f.look("before", 1, 20_000, 2)).toEqual([
      { type: "look", round: 3, look: "before" },
    ]);
  });
});

describe("a clock that jumps back", () => {
  it("neither stops the looks nor hurries them", () => {
    const f = follower();
    f.send({ type: "opened" }, 1_000_000);
    f.full(1_000_000, 1, 1, { answers: "first" });
    expect(f.send({ type: "tick" }, 500)).toEqual([]);
    expect(f.wake({ type: "tick" }, 500)).toEqual({
      type: "wake",
      afterMs: 1_000,
    });
    expect(f.send({ type: "tick" }, 1_500)).toHaveLength(1);
  });

  it("keeps the time that had passed towards the limits", () => {
    const f = settled();
    f.send({ type: "tick" }, 1_000);
    f.look("before", 2, 1_000);
    f.send({ type: "tick" }, 9_000);
    f.send({ type: "tick" }, 100);
    expect(f.send({ type: "tick" }, 2_100)).toEqual([]);
    expect(f.send({ type: "tick" }, 2_101)).toEqual([
      { type: "old", reason: null },
    ]);
  });
});

describe("sameFileTimes", () => {
  const one = (ns: bigint, size: bigint, file: bigint): FileTimes => ({
    entries: new Map([["a", { ns, size, file }]]),
    vanished: false,
  });

  it("sees a difference in time, size, file number or names", () => {
    expect(sameFileTimes(one(1n, 2n, 3n), one(1n, 2n, 3n))).toBe(true);
    expect(sameFileTimes(one(1n, 2n, 3n), one(9n, 2n, 3n))).toBe(false);
    expect(sameFileTimes(one(1n, 2n, 3n), one(1n, 9n, 3n))).toBe(false);
    expect(sameFileTimes(one(1n, 2n, 3n), one(1n, 2n, 9n))).toBe(false);
    expect(
      sameFileTimes(one(1n, 2n, 3n), { entries: new Map(), vanished: false }),
    ).toBe(false);
  });
});
