// OTRK-18: `--json` and the view at the start follow the rules of the page.
// Commands and file times are fakes; the clock of the rules runs faster.
import { expect, test } from "vitest";

import { main } from "../src/cli/main.ts";
import {
  type Asking,
  type ReadResult,
  readOnce,
  SENTENCES,
} from "../src/data/read-once.ts";
import { readSettled } from "../src/data/settle.ts";

const WARNING =
  "Warning: the records kept changing, so this output may be incomplete.";

function answers(id: string): ReadResult {
  return {
    ok: true,
    root: "/repo",
    kind: "legacy",
    dataDirectory: ".quest",
    answers: {
      tasks: [
        {
          id,
          title: `Task ${id}`,
          status: "To Do",
          labels: [],
          acceptanceCriteria: [],
          updatedAt: null,
          priority: null,
          type: null,
          assignees: null,
          ordinal: null,
          milestoneId: null,
          dependencies: [],
          path: `.quest/tasks/${id}.json`,
        },
      ],
      ready: { ok: true, ids: [] },
      questions: [],
      decisions: [],
      milestones: [],
      drafts: [],
    },
    tagOutput: "",
    warnings: [],
  };
}

const broken: ReadResult = { ok: false, sentence: SENTENCES.invalidRecord };

interface Scene {
  /** What round number `round`, from 1, ends with. */
  readonly round: (
    round: number,
  ) => ReadResult | Promise<ReadResult> | Error | "hangs";
  /** Whether the files differ at look number `look`, from 1. */
  readonly changed?: (look: number) => boolean;
  /** Looks from this number on never return. */
  readonly hangsFrom?: number;
  readonly speed?: number;
  /** Ctrl+C once this many rounds have started. */
  readonly stopAt?: number;
}

async function json(scene: Scene) {
  const speed = scene.speed ?? 20;
  const out: string[] = [];
  const err: string[] = [];
  const signals: AbortSignal[] = [];
  let looks = 0;
  let version = 1n;
  let stop = async (): Promise<void> => {};
  const code = await main(
    ["--root", "/repo", "--json"],
    { out: (line) => out.push(line), err: (line) => err.push(line) },
    {
      rootIsDirectory: async () => true,
      repositoryName: async () => "demo",
      releaseFrom: async () => ({
        tag: null,
        tagVersion: null,
        commit: null,
        taggedAt: null,
        packageVersion: null,
        candidate: null,
        packageVersionUnreadable: false,
      }),
      atStop: (given) => {
        stop = given;
      },
      clock: {
        now: () => performance.now() * speed,
        wake: (afterMs, run) => {
          const timer = setTimeout(run, afterMs / speed);
          return () => clearTimeout(timer);
        },
      },
      readTimes: async () => {
        looks += 1;
        if (looks >= (scene.hangsFrom ?? Number.POSITIVE_INFINITY))
          await new Promise(() => {});
        if (scene.changed?.(looks) === true) version += 1n;
        return {
          entries: new Map([["a", { ns: version, size: 0n, file: 1n }]]),
          vanished: false,
        };
      },
      read: async (_folder, signal) => {
        if (signal !== undefined) signals.push(signal);
        const result = scene.round(signals.length);
        if (signals.length === scene.stopAt) setTimeout(() => void stop(), 5);
        if (result === "hangs")
          return new Promise<ReadResult>((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("ended")));
          });
        if (result instanceof Error) throw result;
        return result;
      },
    },
  );
  const output =
    out.length === 0
      ? null
      : (JSON.parse(out.join("")) as {
          issues: { id: string }[];
          stillChanging?: unknown;
        });
  const printed = output?.issues.map((issue) => issue.id) ?? [];
  const keys = output === null ? [] : Object.keys(output);
  return {
    code,
    printed,
    keys,
    stillChanging: output?.stillChanging,
    err,
    rounds: signals.length,
    looks,
    signals,
  };
}

/** The keys of `--json` in 1.0.0, in their order. */
const KEYS = [
  "repository",
  "kind",
  "dataDirectory",
  "overview",
  "issues",
  "release",
  "decisions",
  "planner",
];

test("a quiet project: one round between two looks, and nothing else", async () => {
  const result = await json({ round: () => answers("A-1"), speed: 1 });
  expect(result).toMatchObject({
    code: 0,
    printed: ["A-1"],
    err: [],
    rounds: 1,
    looks: 2,
  });
  expect(result.keys).toEqual(KEYS);
});

test("a change during the round: again, and only the quiet one is printed", async () => {
  const result = await json({
    round: (round) => answers(`A-${round}`),
    changed: (look) => look === 2,
  });
  expect(result).toMatchObject({
    code: 0,
    printed: ["A-2"],
    err: [],
    rounds: 2,
  });
  // One change, then quiet: nothing is added.
  expect(result.keys).toEqual(KEYS);
});

test.each([
  ["an answer with an error", broken],
  ["a round that throws", new Error("spawn EMFILE")],
])("%s once says nothing", async (_name, first) => {
  const result = await json({
    round: (round) => (round === 1 ? first : answers("A-2")),
  });
  expect(result).toMatchObject({ code: 0, printed: ["A-2"], err: [] });
});

test.each([
  ["an answer with an error", broken, SENTENCES.invalidRecord],
  ["a round that throws", new Error("spawn EMFILE"), "spawn EMFILE"],
])("%s at the second look too is exit 1", async (_name, failed, said) => {
  const result = await json({ round: () => failed });
  expect(result).toMatchObject({
    code: 1,
    printed: [],
    err: [`opum-tracker: ${said}`],
    rounds: 2,
  });
});

test("a command at its time limit needs no second round", async () => {
  const result = await json({
    round: () => ({ ok: false, sentence: SENTENCES.timedOut }),
  });
  expect(result).toMatchObject({
    code: 1,
    err: [`opum-tracker: ${SENTENCES.timedOut}`],
    rounds: 1,
  });
});

test("a hanging Git: its sentence after 10 seconds, no second look, exit 1", async () => {
  const speed = 10;
  const began = performance.now();
  const result = await json({
    speed,
    round: () =>
      readOnce(process.cwd(), {
        ask: () =>
          new Promise((done) =>
            setTimeout(() => done({ kind: "timed-out" }), 10_000 / speed),
          ),
        stop: async () => {},
      }),
  });
  // A timer may fire a moment early.
  expect((performance.now() - began) * speed).toBeGreaterThan(9_900);
  expect(result).toMatchObject({
    code: 1,
    printed: [],
    err: ["opum-tracker: Git didn't answer within 10 seconds."],
    rounds: 1,
    looks: 1,
  });
});

test("never quiet for 10 seconds: the newest answers, exit 0 and the warning", async () => {
  const result = await json({
    round: (round) => answers(`A-${round}`),
    changed: () => true,
  });
  expect(result).toMatchObject({ code: 0, err: [WARNING] });
  expect(result.keys).toEqual([...KEYS, "stillChanging"]);
  expect(result.stillChanging).toBe(true);
  expect(result.rounds).toBeGreaterThan(5);
  // The newest of the rounds that ended.
  expect([`A-${result.rounds}`, `A-${result.rounds - 1}`]).toContain(
    result.printed[0],
  );
});

test("never quiet and never an answer: the error there is", async () => {
  const result = await json({ round: () => broken, changed: () => true });
  expect(result).toMatchObject({
    code: 1,
    printed: [],
    err: [`opum-tracker: ${SENTENCES.invalidRecord}`],
  });
});

test("a look that doesn't return: the answers without it, with the warning", async () => {
  const result = await json({ round: () => answers("A-1"), hangsFrom: 1 });
  expect(result).toMatchObject({
    code: 0,
    printed: ["A-1"],
    err: [WARNING],
    rounds: 1,
  });
  expect(result.keys).toEqual([...KEYS, "stillChanging"]);
});

const DISK =
  "Tracker can't read this project: the disk didn't answer within 25 seconds.";

test("a disk that never answers is exit 1 with its sentence", async () => {
  const result = await json({ round: () => "hangs" });
  expect(result).toMatchObject({
    code: 1,
    printed: [],
    err: [`opum-tracker: ${DISK}`],
    rounds: 1,
  });
  expect(result.signals[0]?.aborted).toBe(true);
});

/** readSettled on a clock that only this test moves. */
function byHand(scene: {
  /** Look number `look`, from 1. */
  readonly look?: (look: number) => Promise<void>;
  readonly read: (
    asking: Asking,
    after: (ms: number) => Promise<void>,
    round: number,
  ) => Promise<ReadResult>;
}) {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const clock = {
    now: () => now,
    wake: (afterMs: number, run: () => void) => {
      const timer = { at: now + afterMs, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
  };
  const after = (ms: number) =>
    new Promise<void>((resolve) => {
      clock.wake(ms, resolve);
    });
  const flush = async () => {
    for (let step = 0; step < 40; step += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const seen = { looks: 0, rounds: 0, end: null as unknown };
  void readSettled({
    clock,
    readTimes: async () => {
      seen.looks += 1;
      await scene.look?.(seen.looks);
      return { entries: new Map(), vanished: false };
    },
    read: (_signal, asking) => {
      seen.rounds += 1;
      return scene.read(asking, after, seen.rounds);
    },
  }).then(
    ({ result, incomplete }) => {
      seen.end = {
        at: now,
        said: result.ok ? "answers" : result.sentence,
        incomplete,
      };
    },
    (error: Error) => {
      seen.end = { at: now, said: error.message, incomplete: false };
    },
  );
  /** Runs every timer up to and at `time`. */
  const to = async (time: number) => {
    await flush();
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const timer = timers[0];
      if (timer === undefined || timer.at > time) break;
      timers.shift();
      now = timer.at;
      timer.run();
      await flush();
    }
    now = time;
  };
  return { seen, to, timers: () => timers.length };
}

const never = new Promise<never>(() => {});
const secondLookHangs = (look: number) =>
  look === 1 ? Promise.resolve() : never;

/** A command asked after `disk` ms and answered `command` ms later. */
async function commanded(
  asking: Asking,
  after: (ms: number) => Promise<void>,
  disk: number,
  command: number,
): Promise<void> {
  await after(disk);
  const answered = asking();
  await after(command);
  answered();
}

test.each([
  ["answers", answers("A-1"), "answers", true],
  ["an error", broken, SENTENCES.invalidRecord, false],
  ["a thrown error", new Error("spawn EMFILE"), "spawn EMFILE", false],
])(
  "%s after 10 seconds, then a look that hangs: one second more",
  async (_name, result, said, incomplete) => {
    const run = byHand({
      look: secondLookHangs,
      read: async (asking, after) => {
        await commanded(asking, after, 0, 10_500);
        if (result instanceof Error) throw result;
        return result;
      },
    });
    await run.to(11_499);
    expect(run.seen.end).toBeNull();
    await run.to(11_500);
    expect(run.seen.end).toEqual({ at: 11_500, said, incomplete });
    expect(run.timers()).toBe(0);
  },
);

test.each([
  ["the first read", undefined],
  ["the last attempt", () => never],
])(
  "the disk hangs in %s: its sentence at 25 seconds, not before",
  async (_name, look) => {
    const run = byHand({
      ...(look === undefined ? {} : { look }),
      read: () => never,
    });
    await run.to(24_999);
    expect(run.seen.end).toBeNull();
    await run.to(25_000);
    expect(run.seen.end).toEqual({ at: 25_000, said: DISK, incomplete: false });
    expect(run.seen.rounds).toBe(1);
    expect(run.timers()).toBe(0);
  },
);

test.each([
  [
    "reaches its limit",
    { ok: false, sentence: SENTENCES.timedOut } as ReadResult,
    SENTENCES.timedOut,
    false,
  ],
  ["ends well", answers("A-1"), "answers", true],
  ["throws", new Error("spawn EMFILE"), "spawn EMFILE", false],
])(
  "a slow disk, then a command that %s after 25 seconds",
  async (_name, result, said, incomplete) => {
    const run = byHand({
      read: async (asking, after) => {
        await commanded(asking, after, 12_000, 14_000);
        if (result instanceof Error) throw result;
        return result;
      },
    });
    await run.to(60_000);
    expect(run.seen.end).toEqual({ at: 26_000, said, incomplete });
    // No further look at the disk.
    expect(run.seen.looks).toBe(1);
  },
);

test("past 25 seconds a further command is waited for, the disk is not", async () => {
  const run = byHand({
    read: async (asking, after) => {
      await commanded(asking, after, 12_000, 14_000);
      await commanded(asking, after, 500, 5_000);
      return never;
    },
  });
  await run.to(32_499);
  expect(run.seen.end).toBeNull();
  await run.to(60_000);
  expect(run.seen.end).toEqual({ at: 32_500, said: DISK, incomplete: false });
});

test.each([
  ["an answer", () => Promise.resolve(answers("A-2"))],
  ["an error", () => Promise.reject(new Error("late"))],
])("%s that arrives after the end changes nothing", async (_name, late) => {
  const run = byHand({
    read: async (_asking, after) => {
      await after(30_000);
      return late();
    },
  });
  await run.to(60_000);
  expect(run.seen).toEqual({
    looks: 1,
    rounds: 1,
    end: { at: 25_000, said: DISK, incomplete: false },
  });
});

test("a switch while the name is read starts the round again", async () => {
  let version = 1n;
  let names = 0;
  const out: string[] = [];
  const code = await main(
    ["--root", "/repo", "--json"],
    { out: (line) => out.push(line), err: () => {} },
    {
      rootIsDirectory: async () => true,
      // The files change just as the first name is read.
      repositoryName: async () => {
        names += 1;
        if (names > 1) return "after";
        version += 1n;
        return "before";
      },
      releaseFrom: async () => ({
        tag: null,
        tagVersion: null,
        commit: null,
        taggedAt: null,
        packageVersion: null,
        candidate: null,
        packageVersionUnreadable: false,
      }),
      readTimes: async () => ({
        entries: new Map([["a", { ns: version, size: 0n, file: 1n }]]),
        vanished: false,
      }),
      read: async () => answers("A-1"),
    },
  );
  expect(code).toBe(0);
  expect(JSON.parse(out.join(""))).toMatchObject({ repository: "after" });
});

test("a round says when a command is out", async () => {
  let out = 0;
  let asked = 0;
  const result = await readOnce(
    process.cwd(),
    {
      ask: async (question) => {
        expect(out).toBeGreaterThan(0);
        asked += 1;
        if (question.id === "topLevel-1")
          return { kind: "ok", stdout: process.cwd() };
        return { kind: "timed-out" };
      },
      stop: async () => {},
    },
    {
      asking: () => {
        out += 1;
        return () => {
          out -= 1;
        };
      },
    },
  );
  expect(result).toEqual({ ok: false, sentence: SENTENCES.timedOut });
  expect(asked).toBeGreaterThan(1);
  expect(out).toBe(0);
});

test("Ctrl+C ends the round and says nothing", async () => {
  const result = await json({ round: () => "hangs", stopAt: 1, speed: 1 });
  expect(result).toMatchObject({ code: 1, printed: [], err: [], rounds: 1 });
  expect(result.signals[0]?.aborted).toBe(true);
});
