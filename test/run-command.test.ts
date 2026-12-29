// OTRK-18: the runner (src/data/run-command.ts) — at most six commands at
// once with a seventh waiting, one start per equal question, a command that
// runs too long is ended and the program behind its start file goes with it,
// and the environment of every command is cleaned. The platform-dependent
// kill test runs on every system; the CI start-file job proves the Windows
// branch, which the author could not try.
import { afterEach, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

import { COMMANDS } from "../src/data/commands.ts";
import { gitEnvironment } from "../src/data/git-environment.ts";
import {
  cleanEnvironment,
  createRunner,
  endWindowsTree,
  processGroup,
  type Clock,
  type StartedCommand,
  type StartCommand,
} from "../src/data/run-command.ts";
import {
  planStart,
  type StartEnvironment,
  type StartPlan,
} from "../src/data/start-program.ts";

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

interface Scene {
  readonly root: string;
  readonly project: string;
  readonly programs: string;
}

function scene(): Scene {
  const root = mkdtempSync(join(tmpdir(), "otrk18-run-"));
  created.push(root);
  const project = join(root, "project");
  const programs = join(root, "programs");
  mkdirSync(project, { recursive: true });
  mkdirSync(programs, { recursive: true });
  return { root, project, programs };
}

/** A fake program the start rule finds: an executable script on this system,
 * the npm-shaped command file with a Node entry on Windows. It is never
 * executed — the fake start below intercepts the plan. */
function writeProgram(directory: string, name: string): void {
  mkdirSync(directory, { recursive: true });
  if (process.platform === "win32") {
    writeFileSync(
      join(directory, `${name}.CMD`),
      `@ECHO off\r\n"%_prog%"  "%dp0%\\${name}.js" %*\r\nnode\r\n`,
    );
    writeFileSync(join(directory, `${name}.js`), "// never executed\n");
    return;
  }
  const file = join(directory, name);
  writeFileSync(file, `#!${process.execPath}\n`);
  chmodSync(file, 0o755);
}

function envFor(
  scene: Scene,
  extra: Record<string, string> = {},
): StartEnvironment {
  return { PATH: scene.programs, HOME: scene.root, ...extra };
}

/** A controllable child for the fake start: the runner's view of one command. */
interface FakeChild {
  readonly kills: Array<"SIGTERM" | "SIGKILL">;
  readonly exited: boolean;
  stdout(text: string): void;
  stderr(text: string): void;
  exit(code: number | null, signal?: string | null): void;
  spawnError(message: string): void;
}

function fakeStart(plans: StartPlan[], children: FakeChild[]): StartCommand {
  return (plan, _cwd) => {
    plans.push(plan);
    const state = {
      stdoutHandler: null as ((chunk: string) => void) | null,
      stderrHandler: null as ((chunk: string) => void) | null,
      exitHandler: null as
        | ((code: number | null, signal: string | null) => void)
        | null,
      spawnErrorHandler: null as ((error: Error) => void) | null,
      kills: [] as Array<"SIGTERM" | "SIGKILL">,
      exited: false,
    };
    const started: StartedCommand = {
      pid: 4242,
      onStdout: (handler) => {
        state.stdoutHandler = handler;
      },
      onStderr: (handler) => {
        state.stderrHandler = handler;
      },
      onClose: (handler) => {
        state.exitHandler = handler;
      },
      onSpawnError: (handler) => {
        state.spawnErrorHandler = handler;
      },
      killGroup: (signal) => {
        state.kills.push(signal);
      },
      groupAlive: () => !state.exited,
      release: () => {},
    };
    const child: FakeChild = {
      kills: state.kills,
      get exited() {
        return state.exited;
      },
      stdout: (text) => state.stdoutHandler?.(text),
      stderr: (text) => state.stderrHandler?.(text),
      exit: (code, signal = null) => {
        if (state.exited) return;
        state.exited = true;
        state.exitHandler?.(code, signal);
      },
      spawnError: (message) => {
        if (state.exited) return;
        state.exited = true;
        state.spawnErrorHandler?.(new Error(message));
      },
    };
    children.push(child);
    return started;
  };
}

/** A clock the test moves by hand; nothing runs on real time. */
function fakeClock(
  start = 0,
): Clock & { advance(ms: number): Promise<void>; current(): number } {
  let now = start;
  const waiters: Array<{ time: number; resolve: () => void }> = [];
  return {
    now: () => now,
    until: (time) =>
      new Promise<void>((resolve) => {
        if (now >= time) {
          resolve();
          return;
        }
        waiters.push({ time, resolve });
      }),
    advance: async (ms) => {
      now += ms;
      for (const waiter of [...waiters]) {
        if (now >= waiter.time) waiter.resolve();
      }
      // Let the runner's microtasks run before the caller continues.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    current: () => now,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait until `count` commands were started: the program is looked up on disk
 * first. Gives up after two seconds and leaves the rest to the assertion. */
async function started(plans: readonly unknown[], count: number) {
  const end = Date.now() + 2_000;
  while (plans.length < count && Date.now() < end) await sleep(5);
}

test("a seventh question waits for a free slot", async () => {
  const work = scene();
  writeProgram(work.programs, "opum-tasks");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, children),
    clock: fakeClock(),
  });
  for (let index = 0; index < 6; index += 1) {
    void runner.ask(COMMANDS.taskList([`q${index}`]));
  }
  await started(plans, 6);
  expect(plans).toHaveLength(6);

  let settled = false;
  const seventh = runner.ask(COMMANDS.taskList(["q6"])).then((answer) => {
    settled = true;
    return answer;
  });
  await sleep(20);
  expect(plans).toHaveLength(6);
  expect(settled).toBe(false);

  children[0]?.exit(0, null);
  await started(plans, 7);
  expect(plans).toHaveLength(7);
  expect(settled).toBe(false);

  children[6]?.exit(0, null);
  await expect(seventh).resolves.toEqual({ kind: "ok", stdout: "" });
  for (const child of children.slice(1, 6)) child?.exit(0, null);
});

test("an equal question starts once, and every asker gets the same answer object", async () => {
  const work = scene();
  writeProgram(work.programs, "opum-tasks");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, children),
    clock: fakeClock(),
  });
  const question = COMMANDS.taskList(["id", "status"]);
  const first = runner.ask(question);
  const second = runner.ask(question);
  await started(plans, 1);
  await sleep(20);
  expect(plans).toHaveLength(1);
  children[0]?.stdout("answer");
  children[0]?.exit(0, null);
  const one = await first;
  const two = await second;
  expect(one).toEqual({ kind: "ok", stdout: "answer" });
  expect(two).toBe(one);
});

test("a command that runs too long is ended: the polite signal, the grace, the forced one", async () => {
  const work = scene();
  writeProgram(work.programs, "opum-tasks");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  const clock = fakeClock();
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, children),
    clock,
    timeoutMs: 300,
  });
  const asked = runner.ask(COMMANDS.taskList(["id"]));
  await started(plans, 1);
  expect(children[0]?.exited).toBe(false);
  await clock.advance(400);
  expect(children[0]?.kills).toEqual(["SIGTERM"]);
  await clock.advance(2_000);
  expect(children[0]?.kills).toEqual(["SIGTERM", "SIGKILL"]);
  // The forced signal takes a moment on Windows: no answer before the end.
  let answered = false;
  void asked.then(() => {
    answered = true;
  });
  await clock.advance(100);
  expect(answered).toBe(false);
  children[0]?.exit(null, "SIGKILL");
  await clock.advance(100);
  await expect(asked).resolves.toEqual({ kind: "timed-out" });
});

test("a command that even the forced signal does not end is answered all the same", async () => {
  const { plans, children, clock, runner } = newFakeRunner(scene());
  const asked = runner.ask(COMMANDS.taskList(["id"]));
  await started(plans, 1);
  await clock.advance(400);
  await clock.advance(2_000);
  expect(children[0]?.kills).toEqual(["SIGTERM", "SIGKILL"]);
  await clock.advance(10_000);
  await expect(asked).resolves.toEqual({ kind: "timed-out" });
});

test("a failing command answers failed with its stderr", async () => {
  const work = scene();
  writeProgram(work.programs, "opum-tasks");
  const children: FakeChild[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart([], children),
    clock: fakeClock(),
  });
  const asked = runner.ask(COMMANDS.taskList(["id"]));
  await started(children, 1);
  children[0]?.stderr("invalid record");
  children[0]?.exit(6, null);
  await expect(asked).resolves.toEqual({
    kind: "failed",
    exitCode: 6,
    stderr: "invalid record",
  });
});

test("output is collected without a size limit", async () => {
  const work = scene();
  writeProgram(work.programs, "opum-tasks");
  const children: FakeChild[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart([], children),
    clock: fakeClock(),
  });
  const asked = runner.ask(COMMANDS.taskList(["id"]));
  await started(children, 1);
  const chunk = "x".repeat(4096);
  for (let index = 0; index < 200; index += 1) children[0]?.stdout(chunk);
  children[0]?.exit(0, null);
  const answer = await asked;
  expect(answer).toEqual({ kind: "ok", stdout: chunk.repeat(200) });
});

test("the environment of every command has no task store and no Git redirect, and the command runs in the start folder", async () => {
  const work = scene();
  writeProgram(work.programs, "git");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  let cwd = "";
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work, {
      OPUM_TASKS_TASK_STORE: "/elsewhere/tasks",
      QUEST_TASK_STORE: "/elsewhere/quest",
      GIT_DIR: "/elsewhere/.git",
      GIT_WORK_TREE: "/elsewhere",
      GIT_CONFIG_COUNT: "1",
      PATH: [".", work.project, work.programs].join(delimiter),
    }),
    start: (plan, folder) => {
      cwd = folder;
      const child = fakeStart(plans, children)(plan, folder);
      return child;
    },
    clock: fakeClock(),
  });
  const asked = runner.ask(COMMANDS.releaseTag("%(refname:short)"));
  await started(plans, 1);
  const plan = plans[0];
  expect(plan).toBeDefined();
  const env = plan?.env ?? {};
  // The two task-store variables and the redirecting Git variables are gone;
  // the runner's own quiet switches (GIT_NO_LAZY_FETCH, GIT_TERMINAL_PROMPT)
  // stay.
  const forbidden = [
    "OPUM_TASKS_TASK_STORE",
    "QUEST_TASK_STORE",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_CONFIG_COUNT",
  ];
  for (const name of Object.keys(env)) {
    expect(forbidden.includes(name.toUpperCase()), name).toBe(false);
  }
  expect(env.GIT_NO_LAZY_FETCH).toBe("1");
  expect(env.GIT_OPTIONAL_LOCKS).toBe("0");
  expect(env.GIT_TERMINAL_PROMPT).toBe("0");
  expect(env.OPUM_TASKS_AGENT_PLUGINS).toBe("off");
  expect(env.QUEST_AGENT_PLUGINS).toBe("off");
  // planStart's cleaned PATH: only the absolute folder outside the project.
  expect(env.PATH).toBe(work.programs);
  expect(cwd).toBe(work.project);
  children[0]?.exit(0, null);
  await asked;
});

test("a missing program answers missing", async () => {
  const work = scene();
  const plans: StartPlan[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: { PATH: "" },
    start: fakeStart(plans, []),
    clock: fakeClock(),
  });
  await expect(runner.ask(COMMANDS.taskList(["id"]))).resolves.toEqual({
    kind: "missing",
  });
  expect(plans).toHaveLength(0);
});

test("a program that exists only in the project's node_modules answers only-in-project and is not started", async () => {
  const work = scene();
  const plans: StartPlan[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: { PATH: "" },
    start: fakeStart(plans, []),
    clock: fakeClock(),
  });
  const bin = join(work.project, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "opum-tasks"), "#!not a real program\n");
  await expect(runner.ask(COMMANDS.taskList(["id"]))).resolves.toEqual({
    kind: "only-in-project",
  });
  expect(plans).toHaveLength(0);
});

test("without a project, a program directly in the start folder answers only-in-project and is not started", async () => {
  const work = scene();
  const plans: StartPlan[] = [];
  writeProgram(work.project, "opum-tasks");
  const runner = createRunner({
    project: null,
    startFolder: work.project,
    env: { PATH: work.project },
    start: fakeStart(plans, []),
    clock: fakeClock(),
  });
  await expect(runner.ask(COMMANDS.taskList(["id"]))).resolves.toEqual({
    kind: "only-in-project",
  });
  expect(plans).toHaveLength(0);
});

test("a start the rule refuses answers refused", async () => {
  const plans: StartPlan[] = [];
  const work = scene();
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: {},
    // A real refusal of planStart: a command that is a path.
    plan: (_name, args, options) => planStart("./git", args, options),
    start: fakeStart(plans, []),
    clock: fakeClock(),
  });
  const answer = await runner.ask(COMMANDS.taskList(["id"]));
  expect(answer.kind).toBe("refused");
  expect((answer as { reason: string }).reason).toContain(
    "by its name on PATH",
  );
  expect(plans).toHaveLength(0);
});

test("opum-tasks is tried before quest, opum-context before lore", async () => {
  const work = scene();
  writeProgram(work.programs, "quest");
  writeProgram(work.programs, "lore");
  writeProgram(work.programs, "git");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, children),
    clock: fakeClock(),
  });
  void runner.ask(COMMANDS.taskList(["id"]));
  void runner.ask(COMMANDS.contextExport());
  void runner.ask(COMMANDS.tagList());
  await started(plans, 3);
  // Each kind is looked up for itself, so they start in any order. On Windows
  // Node is given the file behind the command file (design 2a).
  const suffix = process.platform === "win32" ? ".js" : "";
  const runs = (plan: StartPlan, name: string) =>
    basename(plan.argv[1] ?? "") === `${name}${suffix}`;
  const order = (plan: StartPlan) =>
    ["quest", "lore", "git"].findIndex((name) => runs(plan, name));
  plans.sort((a, b) => order(a) - order(b));
  expect(plans.map((plan) => runs(plan, "quest"))).toEqual([
    true,
    false,
    false,
  ]);
  expect(plans.map((plan) => runs(plan, "lore"))).toEqual([false, true, false]);
  expect(plans.map((plan) => runs(plan, "git"))).toEqual([false, false, true]);
  for (const child of children) child?.exit(0, null);
});

test("an asker that aborts stops waiting; the last one to go ends the command", async () => {
  const work = scene();
  writeProgram(work.programs, "opum-tasks");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  const clock = fakeClock();
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, children),
    clock,
    timeoutMs: 300,
  });
  const controller = new AbortController();
  const asked = runner.ask(COMMANDS.taskList(["id"]), controller.signal);
  await started(plans, 1);
  expect(plans).toHaveLength(1);
  controller.abort();
  await expect(asked).rejects.toMatchObject({ name: "AbortError" });
  await clock.advance(0);
  expect(children[0]?.kills).toEqual(["SIGTERM"]);
  await clock.advance(2_000);
  expect(children[0]?.kills).toEqual(["SIGTERM", "SIGKILL"]);
});

test("search text --help stays a word: the argv carries it whole after --", async () => {
  const work = scene();
  writeProgram(work.programs, "opum-context");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, children),
    clock: fakeClock(),
  });
  const asked = runner.ask(COMMANDS.contextQuery("--help"));
  await started(plans, 1);
  expect(plans[0]?.argv.slice(2)).toEqual(["query", "--json", "--", "--help"]);
  children[0]?.exit(0, null);
  await asked;
});

/** A program that really runs: `body` is its CommonJS source. */
function writeRealProgram(scene: Scene, name: string, body: string): void {
  writeProgram(scene.programs, name);
  if (process.platform === "win32") {
    writeFileSync(join(scene.programs, `${name}.js`), body);
    return;
  }
  writeFileSync(join(scene.programs, name), `#!${process.execPath}\n${body}`);
}

/** Source that writes the marker in one step, so it is never read half. */
function writeMarker(value: string): string {
  return `const fs = require("node:fs");\nfs.writeFileSync(process.env.HANG_MARKER + ".part", JSON.stringify(${value}));\nfs.renameSync(process.env.HANG_MARKER + ".part", process.env.HANG_MARKER);\n`;
}

async function readMarker(
  marker: string,
): Promise<{ self: number; child: number }> {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    if (existsSync(marker)) {
      return JSON.parse(readFileSync(marker, "utf8")) as {
        self: number;
        child: number;
      };
    }
    await sleep(20);
  }
  throw new Error("the program never wrote its marker");
}

/** The wall clock, which the test can move past the time limit once the
 * program has shown that it runs. */
function jumpingClock(): Clock & { expire(): void } {
  let jump = 0;
  const now = () => Date.now() + jump;
  return {
    now,
    until: (time, signal) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearInterval(timer);
          resolve();
        };
        const timer = setInterval(() => {
          if (now() >= time) done();
        }, 10);
        signal?.addEventListener("abort", done, { once: true });
      }),
    expire: () => {
      jump += 3_600_000;
    },
  };
}

function realRunner(work: Scene, clock?: Clock) {
  const marker = join(work.root, "hanging-pids.json");
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work, { HANG_MARKER: marker }),
    timeoutMs: 60_000,
    ...(clock === undefined ? {} : { clock }),
  });
  return { marker, runner };
}

test("ending a command ends what it started too: a hanging command and its child are gone", async () => {
  const work = scene();
  writeRealProgram(
    work,
    "opum-tasks",
    `const { spawn } = require("node:child_process");\nconst child = spawn(process.execPath, ["-e", "setTimeout(function(){}, 30000)"], { stdio: "ignore" });\n${writeMarker("{ self: process.pid, child: child.pid }")}setTimeout(function(){}, 30000);\n`,
  );
  const clock = jumpingClock();
  const { marker, runner } = realRunner(work, clock);
  const asked = runner.ask(COMMANDS.taskList(["id"]));
  // The fake writes its own pid and its child's pid; both must be gone, so
  // the kill reached past the first process. On Windows this is the CI-proven
  // branch (taskkill /T), not tried by the author.
  const pids = await readMarker(marker);
  clock.expire();
  await expect(asked).resolves.toEqual({ kind: "timed-out" });
  await expectGone(pids.self);
  await expectGone(pids.child);
}, 40_000);

test("an answer of several megabytes is complete, every byte counted", async () => {
  const work = scene();
  writeRealProgram(
    work,
    "opum-tasks",
    `process.stdout.write("x".repeat(8 * 1024 * 1024));\n`,
  );
  const { runner } = realRunner(work);
  const answer = await runner.ask(COMMANDS.taskList(["id"]));
  expect(answer.kind).toBe("ok");
  expect((answer as { stdout: string }).stdout.length).toBe(8 * 1024 * 1024);
}, 40_000);

test("output that arrives after the program has ended is part of the answer", async () => {
  const work = scene();
  const writer = `setTimeout(function () { process.stdout.write("x".repeat(4 * 1024 * 1024)); }, 300);`;
  writeRealProgram(
    work,
    "opum-tasks",
    `const { spawn } = require("node:child_process");\nspawn(process.execPath, ["-e", ${JSON.stringify(writer)}], { stdio: ["ignore", "inherit", "inherit"], detached: process.platform === "win32", cwd: require("node:os").tmpdir() }).unref();\n`,
  );
  const { runner } = realRunner(work);
  const answer = await runner.ask(COMMANDS.taskList(["id"]));
  expect(answer.kind).toBe("ok");
  expect((answer as { stdout: string }).stdout.length).toBe(4 * 1024 * 1024);
}, 40_000);

/** A program that ends at once and leaves a child holding its output. */
function leaveOutputOpen(work: Scene, detached: string): void {
  writeRealProgram(
    work,
    "opum-tasks",
    `const { spawn } = require("node:child_process");\nconst child = spawn(process.execPath, ["-e", "setTimeout(function(){}, 20000)"], { stdio: ["ignore", "inherit", "inherit"], detached: ${detached}, cwd: require("node:os").tmpdir() });\nchild.unref();\n${writeMarker("{ self: process.pid, child: child.pid }")}`,
  );
}

test("a child that holds the output open after the program ended: timed-out at the limit, and the child is gone", async () => {
  const work = scene();
  // On Windows a child that is not detached ends with its parent, and one that
  // is cannot be reached once the parent is gone: the answer still comes.
  leaveOutputOpen(work, 'process.platform === "win32"');
  const clock = jumpingClock();
  const { marker, runner } = realRunner(work, clock);
  const asked = runner.ask(COMMANDS.taskList(["id"]));
  const pids = await readMarker(marker);
  await expectGone(pids.self);
  clock.expire();
  await expect(asked).resolves.toEqual({ kind: "timed-out" });
  if (process.platform === "win32") process.kill(pids.child);
  await expectGone(pids.child);
}, 40_000);

test("a child out of reach that holds the output open does not make the answer wait", async () => {
  const work = scene();
  leaveOutputOpen(work, "true");
  const clock = jumpingClock();
  const { marker, runner } = realRunner(work, clock);
  const asked = runner.ask(COMMANDS.taskList(["id"]));
  const pids = await readMarker(marker);
  try {
    await expectGone(pids.self);
    clock.expire();
    await expect(asked).resolves.toEqual({ kind: "timed-out" });
    // It still runs: the answer did not wait for it.
    expect(() => process.kill(pids.child, 0)).not.toThrow();
  } finally {
    process.kill(pids.child, "SIGKILL");
  }
}, 40_000);

// Windows has no signal a program could ignore.
test.skipIf(process.platform === "win32")(
  "a child that ignores the polite signal gets the forced one, also when the program itself obeyed",
  async () => {
    const work = scene();
    const stubborn = `process.on("SIGTERM", function () {}); ${writeMarker("{ self: process.ppid, child: process.pid }")} setTimeout(function(){}, 20000);`;
    writeRealProgram(
      work,
      "opum-tasks",
      `const { spawn } = require("node:child_process");\nspawn(process.execPath, ["-e", ${JSON.stringify(stubborn)}], { stdio: "ignore" });\nsetTimeout(function(){}, 30000);\n`,
    );
    const clock = jumpingClock();
    const { marker, runner } = realRunner(work, clock);
    const asked = runner.ask(COMMANDS.taskList(["id"]));
    const pids = await readMarker(marker);
    clock.expire();
    await expect(asked).resolves.toEqual({ kind: "timed-out" });
    await expectGone(pids.self);
    await expectGone(pids.child);
  },
  40_000,
);

test("a group whose number went to another process is never signalled", () => {
  const sent: Array<[number, string | number]> = [];
  const group = processGroup(
    4242,
    () => true,
    (target, signal) => {
      // A process with the number exists again, and so does a group.
      sent.push([target, signal]);
    },
  );
  group.signal("SIGKILL");
  expect(sent.filter(([, signal]) => signal !== 0)).toEqual([]);
});

test("a group that was once empty is never signalled, whatever has the number later", () => {
  let groupExists = false;
  const sent: Array<string | number> = [];
  const group = processGroup(
    4242,
    () => true,
    (target, signal) => {
      if (target > 0 || (signal === 0 && !groupExists)) {
        throw Object.assign(new Error("none"), { code: "ESRCH" });
      }
      if (signal !== 0) sent.push(signal);
    },
  );
  expect(group.alive()).toBe(false);
  groupExists = true;
  group.signal("SIGKILL");
  expect(sent).toEqual([]);
});

test("a group whose first process ended is signalled while members remain", () => {
  const sent: Array<[number, string | number]> = [];
  const group = processGroup(
    4242,
    () => true,
    (target, signal) => {
      if (target > 0) {
        throw Object.assign(new Error("none"), { code: "ESRCH" });
      }
      if (signal !== 0) sent.push([target, signal]);
    },
  );
  group.signal("SIGKILL");
  expect(sent).toEqual([[-4242, "SIGKILL"]]);
});

test("a taskkill that cannot start ends nothing else, and shows no window", () => {
  const killer = new EventEmitter();
  let shown: unknown;
  endWindowsTree(4242, true, (_file, args, options) => {
    shown = { args, options };
    return killer;
  });
  expect(shown).toEqual({
    args: ["/pid", "4242", "/T", "/F"],
    options: { stdio: "ignore", windowsHide: true },
  });
  // Without a handler, an emitted error is thrown.
  expect(() => killer.emit("error", new Error("no taskkill"))).not.toThrow();
  expect(() =>
    endWindowsTree(4242, true, () => {
      throw new Error("spawn failed");
    }),
  ).not.toThrow();
});

test("setting the system's time back does not move a time limit", async () => {
  const work = scene();
  writeRealProgram(work, "opum-tasks", "setTimeout(function(){}, 30000);\n");
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    timeoutMs: 300,
  });
  // The system's time stands still in the past: a limit that read it would
  // never be reached.
  const frozen = vi.spyOn(Date, "now").mockReturnValue(0);
  try {
    await expect(runner.ask(COMMANDS.taskList(["id"]))).resolves.toEqual({
      kind: "timed-out",
    });
  } finally {
    frozen.mockRestore();
  }
}, 20_000);

test("the process can end as soon as it has its answer: no timer is left", () => {
  const work = scene();
  writeRealProgram(work, "opum-tasks", `process.stdout.write("done");\n`);
  const built = (file: string) =>
    pathToFileURL(join(import.meta.dirname, "..", "dist", "data", file)).href;
  const script = join(work.root, "ask-once.mjs");
  writeFileSync(
    script,
    `import { COMMANDS } from ${JSON.stringify(built("commands.js"))};
import { createRunner } from ${JSON.stringify(built("run-command.js"))};
const runner = createRunner({
  project: ${JSON.stringify(work.project)},
  startFolder: ${JSON.stringify(work.project)},
  env: { PATH: ${JSON.stringify(work.programs)} },
  timeoutMs: 120000,
});
const answer = await runner.ask(COMMANDS.taskList(["id"]));
process.stdout.write(answer.kind + " " + answer.stdout);
`,
  );
  const run = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    timeout: 30_000,
  });
  expect(run.stderr).toBe("");
  expect(run.stdout).toBe("ok done");
  expect(run.status).toBe(0);
}, 40_000);

function newFakeRunner(work: Scene) {
  writeProgram(work.programs, "opum-tasks");
  const plans: StartPlan[] = [];
  const children: FakeChild[] = [];
  const clock = fakeClock();
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, children),
    clock,
    timeoutMs: 300,
  });
  return { plans, children, clock, runner };
}

test("an asker whose signal is already aborted leaves nothing behind", async () => {
  const { plans, children, runner } = newFakeRunner(scene());
  const question = COMMANDS.taskList(["id"]);
  await expect(runner.ask(question, AbortSignal.abort())).rejects.toMatchObject(
    { name: "AbortError" },
  );
  const asked = runner.ask(question);
  await started(plans, 1);
  expect(plans).toHaveLength(1);
  children[0]?.exit(0, null);
  await expect(asked).resolves.toEqual({ kind: "ok", stdout: "" });
});

test("a queued question that is aborted leaves nothing behind", async () => {
  const { plans, children, runner } = newFakeRunner(scene());
  for (let index = 0; index < 6; index += 1) {
    void runner.ask(COMMANDS.taskList([`q${index}`]));
  }
  const controller = new AbortController();
  const question = COMMANDS.taskList(["q6"]);
  const queued = runner.ask(question, controller.signal);
  await started(plans, 6);
  controller.abort();
  await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  for (const child of children) child.exit(0, null);
  await sleep(10);
  expect(plans).toHaveLength(6);
  const again = runner.ask(question);
  await started(plans, 7);
  expect(plans).toHaveLength(7);
  children[6]?.exit(0, null);
  await expect(again).resolves.toEqual({ kind: "ok", stdout: "" });
});

test("asking again while the aborted command is being ended starts afresh, after it", async () => {
  const { plans, children, runner } = newFakeRunner(scene());
  const question = COMMANDS.taskList(["id"]);
  const controller = new AbortController();
  const first = runner.ask(question, controller.signal);
  await started(plans, 1);
  controller.abort();
  const second = runner.ask(question);
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  await sleep(10);
  // Never twice at once: the old one is still there.
  expect(plans).toHaveLength(1);
  children[0]?.exit(null, "SIGTERM");
  await started(plans, 2);
  expect(plans).toHaveLength(2);
  children[1]?.exit(0, null);
  await expect(second).resolves.toEqual({ kind: "ok", stdout: "" });
});

test("asking while a command that ran too long is being ended starts afresh", async () => {
  const { plans, children, clock, runner } = newFakeRunner(scene());
  const question = COMMANDS.taskList(["id"]);
  const first = runner.ask(question);
  await started(plans, 1);
  await clock.advance(400);
  expect(children[0]?.kills).toEqual(["SIGTERM"]);
  const second = runner.ask(question);
  children[0]?.exit(null, "SIGTERM");
  await expect(first).resolves.toEqual({ kind: "timed-out" });
  await started(plans, 2);
  expect(plans).toHaveLength(2);
  children[1]?.exit(0, null);
  await expect(second).resolves.toEqual({ kind: "ok", stdout: "" });
});

test("of two askers one leaves: the command goes on and the other gets the answer", async () => {
  const { plans, children, runner } = newFakeRunner(scene());
  const question = COMMANDS.taskList(["id"]);
  const controller = new AbortController();
  const leaving = runner.ask(question, controller.signal);
  const staying = runner.ask(question);
  await started(plans, 1);
  controller.abort();
  await expect(leaving).rejects.toMatchObject({ name: "AbortError" });
  await sleep(10);
  expect(children[0]?.kills).toEqual([]);
  children[0]?.exit(0, null);
  await expect(staying).resolves.toEqual({ kind: "ok", stdout: "" });
  expect(plans).toHaveLength(1);
});

test("a look for a program that never returns: timed-out at the limit, and only one is out", async () => {
  const work = scene();
  let looks = 0;
  const plans: StartPlan[] = [];
  const clock = fakeClock();
  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env: envFor(work),
    start: fakeStart(plans, []),
    clock,
    timeoutMs: 300,
    plan: () => {
      looks += 1;
      return new Promise<StartPlan>(() => {});
    },
  });
  for (const fields of ["one", "two", "three"]) {
    const asked = runner.ask(COMMANDS.taskList([fields]));
    await sleep(10);
    await clock.advance(400);
    await expect(asked).resolves.toEqual({ kind: "timed-out" });
  }
  expect([looks, plans.length]).toEqual([1, 0]);
  await runner.stop();
});

test("stop ends every running command and refuses new questions", async () => {
  const { plans, children, runner } = newFakeRunner(scene());
  const asked = [];
  for (let index = 0; index < 7; index += 1) {
    asked.push(
      expect(runner.ask(COMMANDS.taskList([`q${index}`]))).rejects.toThrow(
        /is stopping/,
      ),
    );
  }
  await started(plans, 6);
  let stopped = false;
  const stopping = runner.stop().then(() => {
    stopped = true;
  });
  await Promise.all(asked);
  await sleep(10);
  expect(children.map((child) => child.kills)).toEqual(
    Array.from({ length: 6 }, () => ["SIGTERM"]),
  );
  expect(stopped).toBe(false);
  for (const child of children) child.exit(null, "SIGTERM");
  await stopping;
  expect(plans).toHaveLength(6);
  await expect(runner.ask(COMMANDS.taskList(["id"]))).rejects.toThrow(
    /is stopping/,
  );
  expect(plans).toHaveLength(6);
});

test("on Windows a variable name counts in any spelling", () => {
  const source = {
    Git_Dir: "/elsewhere",
    git_config_key_0: "a",
    git_optional_locks: "1",
    Quest_Task_Store: "/elsewhere",
    Keep: "yes",
  };
  const windows = cleanEnvironment(source, "win32");
  expect(Object.keys(windows).sort()).toEqual([
    "GIT_NO_LAZY_FETCH",
    "GIT_OPTIONAL_LOCKS",
    "GIT_TERMINAL_PROMPT",
    "Keep",
    "OPUM_TASKS_AGENT_PLUGINS",
    "QUEST_AGENT_PLUGINS",
  ]);
  expect(windows.GIT_OPTIONAL_LOCKS).toBe("0");
  expect(Object.keys(gitEnvironment(source, "win32")).sort()).toEqual([
    "GIT_NO_LAZY_FETCH",
    "GIT_OPTIONAL_LOCKS",
    "GIT_TERMINAL_PROMPT",
    "Keep",
    "NoDefaultCurrentDirectoryInExePath",
    "Quest_Task_Store",
  ]);
  // Elsewhere another spelling is another variable.
  expect(cleanEnvironment(source, "linux").Git_Dir).toBe("/elsewhere");
});

test("status writes nothing: the index of a real repository stays byte for byte", async () => {
  const work = scene();
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !name.toUpperCase().startsWith("GIT_")) {
      env[name] = value;
    }
  }
  env.HOME = work.root;
  env.USERPROFILE = work.root;
  const git = (...args: string[]) => {
    const run = spawnSync("git", args, {
      cwd: work.project,
      env,
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
  };
  const file = join(work.project, "notes.txt");
  writeFileSync(file, "same content\n");
  git("init", "--quiet");
  git("add", "notes.txt");
  git(
    "-c",
    "user.name=Sam Sample",
    "-c",
    "user.email=sam@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    "notes",
  );
  // Another time, the same content: a plain status would refresh the index.
  utimesSync(file, new Date("2001-01-01"), new Date("2001-01-01"));
  const index = join(work.project, ".git", "index");
  const before = readFileSync(index);

  const runner = createRunner({
    project: work.project,
    startFolder: work.project,
    env,
  });
  const answer = await runner.ask(COMMANDS.worktreeStatus());
  expect(answer.kind).toBe("ok");
  expect(readFileSync(index).equals(before)).toBe(true);

  // The control: without the two switches this repository's index does change.
  git("status");
  expect(readFileSync(index).equals(before)).toBe(false);
}, 40_000);

async function expectGone(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await sleep(20);
  }
  throw new Error(`process ${pid} is still alive`);
}
