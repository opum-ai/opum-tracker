// OTRK-18: branches switched all the time while `--json` runs 30 times with
// 2,000 tasks: every output is one of the two branches. Without the second
// look at the file times, mixed ones appear. Also what the two looks cost.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { main } from "../../src/cli/main.ts";
import { readFileTimes } from "../../src/data/file-times.ts";
import { readOnce } from "../../src/data/read-once.ts";
import { createRunner } from "../../src/data/run-command.ts";
import { endStartedPrograms } from "../helpers/leftovers.ts";
import {
  cleanupProjects,
  createProject,
  lockLargeProjects,
  type Project,
  unlockLargeProjects,
} from "../helpers/project.ts";
import {
  commands,
  type Delays,
  gitMeanwhile,
  otherBranch,
  pause,
  retitle,
  taskFile,
} from "./helpers.ts";

const ended: Array<() => Promise<void>> = [];
beforeAll(lockLargeProjects, 900_000);
afterEach(async () => {
  for (const end of ended.splice(0)) await end();
  const left = await endStartedPrograms();
  cleanupProjects();
  expect(left).toEqual([]);
});
afterAll(unlockLargeProjects);

/** The list of all tasks is read at once, everything else a little later. */
const DELAYS: Delays = {
  ready: 300,
  question: 300,
  decision: 300,
  milestone: 300,
  draft: 300,
};

interface Run {
  readonly code: number | null;
  readonly out: string;
  readonly warned: boolean;
  readonly err: readonly string[];
}

/** `--json` as the program runs it, with the test's commands. */
function program(project: Project, verify: boolean): () => Promise<Run> {
  const { env, log, remove } = commands(project, DELAYS);
  const runner = createRunner({
    project: project.root,
    startFolder: project.root,
    env,
  });
  ended.push(async () => {
    await runner.stop();
    log();
    remove();
  });
  return async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      ["--root", project.root, "--json"],
      { out: (line) => out.push(line), err: (line) => err.push(line) },
      {
        verify,
        read: (folder, signal) =>
          readOnce(folder, runner, {
            env,
            ...(signal === undefined ? {} : { signal }),
          }),
      },
    );
    log();
    return {
      code,
      out: out.join("\n"),
      warned: err.some((line) => line.includes("kept changing")),
      err,
    };
  };
}

async function thirtyRuns(verify: boolean) {
  const project = createProject({ tasks: 2000, layout: "new", seed: 64 });
  otherBranch(project);
  const json = program(project, verify);

  // Each branch once, left alone: what its output is.
  const main_ = await json();
  await gitMeanwhile(project, "switch", "-q", "other");
  const other = await json();
  await gitMeanwhile(project, "switch", "-q", "main");
  expect([main_.code, other.code]).toEqual([0, 0]);
  expect(other.out).not.toBe(main_.out);

  let running = true;
  let switches = 0;
  const switching = (async () => {
    // Uneven, about once a second, so that no pace of the rounds fits it.
    const pauses = [700, 1_300, 400, 1_800, 900, 600, 2_200, 1_000];
    while (running) {
      await pause(pauses[switches % pauses.length] as number);
      switches += 1;
      await gitMeanwhile(
        project,
        "switch",
        "-q",
        switches % 2 === 1 ? "other" : "main",
      );
    }
  })();

  const runs: Run[] = [];
  try {
    for (let count = 0; count < 30; count += 1) {
      runs.push(await json());
      // Not in step with the switches.
      await pause((count * 137) % 500);
    }
  } finally {
    running = false;
    await switching;
  }
  return {
    wrong: runs.filter(
      (run) =>
        run.code === 0 &&
        !run.warned &&
        run.out !== main_.out &&
        run.out !== other.out,
    ).length,
    errors: runs.filter((run) => run.code !== 0).map((run) => run.err),
    warned: runs.filter((run) => run.warned).length,
    runs: runs.length,
    switches,
  };
}

describe.skipIf(process.platform === "win32")("--json during switches", () => {
  test("30 runs with 2,000 tasks: no wrong output, no false error", async () => {
    const result = await thirtyRuns(true);
    console.log(`--json during switches: ${JSON.stringify(result)}`);
    expect(result).toMatchObject({ wrong: 0, errors: [], runs: 30 });
  }, 600_000);

  test.each([40, 2000] as const)(
    "one switch during a run with %i tasks: no extra key",
    async (tasks) => {
      const project = createProject({ tasks, layout: "new", seed: 66 });
      otherBranch(project);
      const json = program(project, true);

      const running = json();
      await pause(150);
      await gitMeanwhile(project, "switch", "-q", "other");
      const during = await running;
      const after = await json();

      expect([during.code, during.warned]).toEqual([0, false]);
      expect(Object.keys(JSON.parse(during.out) as object)).not.toContain(
        "stillChanging",
      );
      expect(during.out).toBe(after.out);
    },
    600_000,
  );

  test.each([40, 2000] as const)(
    "writing all the time to %i tasks: the extra key is the last one",
    async (tasks) => {
      const project = createProject({ tasks, layout: "new", seed: 67 });
      const json = program(project, true);

      let writing = true;
      let writes = 0;
      const writer = (async () => {
        while (writing) {
          writes += 1;
          retitle(taskFile(project, "DEM-2"), `Write ${writes}`);
          await pause(100);
        }
      })();
      let result: Run;
      try {
        result = await json();
      } finally {
        writing = false;
        await writer;
      }

      expect([result.code, result.warned]).toEqual([0, true]);
      const printed = JSON.parse(result.out) as { stillChanging?: unknown };
      expect(Object.keys(printed).at(-1)).toBe("stillChanging");
      expect(printed.stillChanging).toBe(true);
    },
    600_000,
  );

  test("without the second look, the same gives wrong outputs", async () => {
    const result = await thirtyRuns(false);
    console.log(
      `--json during switches without the rule: ${JSON.stringify(result)}`,
    );
    expect(result.wrong).toBeGreaterThan(0);
  }, 600_000);

  test.each([40, 2000] as const)(
    "what the two looks cost with %i tasks",
    async (tasks) => {
      const project = createProject({ tasks, layout: "new", seed: 65 });
      const took: number[] = [];
      for (let count = 0; count < 20; count += 1) {
        const began = performance.now();
        await readFileTimes(project.root);
        await readFileTimes(project.root);
        took.push(performance.now() - began);
      }
      took.sort((a, b) => a - b);
      console.log(
        `two looks, ${tasks} tasks: median ${took[10]?.toFixed(1)} ms, slowest ${took[19]?.toFixed(1)} ms`,
      );
      expect(took[10]).toBeLessThan(1_000);
    },
    600_000,
  );
});
