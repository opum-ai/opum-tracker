// OTRK-18, spec tests 1 (data part), 13 and 17: `--json` of the BUILT program,
// now from the commands. It must print what the old reader printed, and say in
// one sentence what is wrong when it can't.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, parse, resolve } from "node:path";

import { main } from "../src/cli/main.ts";
import { readOnce, SENTENCES } from "../src/data/read-once.ts";
import type { Answer, Runner } from "../src/data/run-command.ts";
import { oldReaderJson } from "./helpers/old-reader.ts";
import {
  cleanupProjects,
  createProject,
  lockLargeProjects,
  type Project,
  type ProjectLayout,
  unlockLargeProjects,
} from "./helpers/project.ts";
import {
  gitFolder,
  programEnvironment,
  type ToolVersion,
  toolsPath,
} from "./helpers/tools.ts";

const bin = resolve("dist/bin/opum-tracker.js");
const git = gitFolder();

beforeAll(lockLargeProjects, 600_000);
afterEach(() => {
  cleanupProjects();
});
afterAll(() => {
  unlockLargeProjects();
  git.remove();
});

const READERS = [
  { version: "1.0.0", layout: "new" },
  { version: "1.0.1", layout: "new" },
  { version: "0.15.1", layout: "legacy" },
] as const satisfies ReadonlyArray<{
  version: ToolVersion;
  layout: ProjectLayout;
}>;

function run(
  project: Project,
  path: readonly string[],
  root = project.root,
  timeout = 60_000,
) {
  const result = spawnSync(process.execPath, [bin, "--root", root, "--json"], {
    env: programEnvironment(path, project.home),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout,
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const withTools = (version: ToolVersion) => [toolsPath(version), git.folder];

async function expectSameAsOldReader(
  project: Project,
  version: ToolVersion,
): Promise<void> {
  const result = run(project, withTools(version));
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  const expected = await oldReaderJson(project.root);
  // Compared as text too: the order of keys and lists is part of the output.
  expect(JSON.parse(result.stdout)).toEqual(JSON.parse(expected));
  expect(result.stdout === expected, "the same bytes").toBe(true);
}

function recordFiles(project: Project): string[] {
  return ["tasks", "completed", "archive/tasks"].flatMap((folder) => {
    const directory = join(project.root, project.dataDirectory, folder);
    return readdirSync(directory).map((name) => join(directory, name));
  });
}

function rewrite(
  file: string,
  change: (record: Record<string, unknown>) => void,
): void {
  const record = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    unknown
  >;
  change(record);
  writeFileSync(file, `${JSON.stringify(record)}\n`);
}

describe("--json from the commands prints what the old reader printed", () => {
  for (const { version, layout } of READERS) {
    for (const tasks of [40, 2000] as const) {
      test(`${version}, ${tasks} tasks`, async () => {
        const project = createProject({ tasks, layout, seed: 21 });
        await expectSameAsOldReader(project, version);
      }, 120_000);
    }

    test(`${version}: equal times stay in the order of the files, archived tasks included`, async () => {
      const project = createProject({ tasks: 40, layout, seed: 22 });
      for (const file of recordFiles(project))
        rewrite(file, (record) => {
          record.updatedAt = "2026-12-05T00:00:00.000Z";
        });
      await expectSameAsOldReader(project, version);
    });
  }

  test("a tag and a package.json give the same release", async () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 23 });
    writeFileSync(join(project.root, "package.json"), '{"version":"2.0.0"}');
    expect(spawnSync("git", ["-C", project.root, "tag", "v1.0.0"]).status).toBe(
      0,
    );
    await expectSameAsOldReader(project, "1.0.1");
    const printed = JSON.parse(run(project, withTools("1.0.1")).stdout) as {
      release: { tag: string; candidate: string };
    };
    expect(printed.release).toMatchObject({
      tag: "v1.0.0",
      candidate: "2.0.0",
    });
  });

  for (const { version, layout } of READERS) {
    test(`${version}: with a loop, and with a task that waits for a missing one, everything is printed`, async () => {
      const looped = createProject({
        tasks: 40,
        layout,
        seed: 24,
        loop: true,
      });
      await expectSameAsOldReader(looped, version);
      cleanupProjects();
      const project = createProject({ tasks: 40, layout, seed: 24 });
      rewrite(
        join(project.root, project.dataDirectory, "tasks", "DEM-2.json"),
        (record) => {
          record.dependencies = ["DEM-999"];
        },
      );
      await expectSameAsOldReader(project, version);
    });
  }

  test("started in a subfolder, the whole project is shown", () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 25 });
    const sub = join(project.root, "src", "deep");
    mkdirSync(sub, { recursive: true });
    const whole = run(project, withTools("1.0.1"));
    const below = run(project, withTools("1.0.1"), sub);
    expect(below.status).toBe(0);
    expect(below.stderr).toBe("");
    expect(below.stdout).toBe(whole.stdout);
  });

  test("zero tasks is no error", () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 26 });
    for (const file of recordFiles(project)) rmSync(file);
    rmSync(join(project.root, project.dataDirectory, "planning.json"));
    const result = run(project, withTools("1.0.1"));
    expect(result.status).toBe(0);
    const printed = JSON.parse(result.stdout) as { issues: unknown[] };
    expect(printed.issues).toEqual([]);
  });

  test("the program ends once it has printed, not when a time limit runs out", () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 27 });
    // The time limit of a command is 10 seconds.
    const result = run(project, withTools("1.0.1"), project.root, 8_000);
    expect(result.status).toBe(0);
  });
});

describe("what is wrong is said in one sentence, with exit 1", () => {
  function expectSentence(
    result: ReturnType<typeof run>,
    sentence: string,
  ): void {
    expect(result.stderr).toBe(`opum-tracker: ${sentence}\n`);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
  }

  const small = (layout: ProjectLayout = "new") =>
    createProject({ tasks: 40, layout, seed: 31 });

  test("without Opum Tasks", () => {
    expectSentence(
      run(small(), [git.folder]),
      "Opum Tasks isn't installed. Install it: npm install -g @opum-ai/tasks",
    );
  });

  test("with Opum Tasks only inside the project, which is not started", () => {
    const project = small();
    const inside = join(project.root, "node_modules", ".bin");
    mkdirSync(inside, { recursive: true });
    const command = join(
      inside,
      process.platform === "win32" ? "opum-tasks.CMD" : "opum-tasks",
    );
    writeFileSync(command, "#!/bin/sh\nexit 0\n");
    chmodSync(command, 0o755);
    expectSentence(
      run(project, [inside, git.folder]),
      "Opum Tasks is only installed inside this project. Install it for your computer: npm install -g @opum-ai/tasks",
    );
  });

  /** An opum-tasks in `folder`, which may not start from there. */
  function writeRefused(folder: string): void {
    mkdirSync(folder, { recursive: true });
    const command = join(
      folder,
      process.platform === "win32" ? "opum-tasks.CMD" : "opum-tasks",
    );
    writeFileSync(command, "#!/bin/sh\nexit 0\n");
    chmodSync(command, 0o755);
  }

  const ONLY_IN_PROJECT =
    "Opum Tasks is only installed inside this project. Install it for your computer: npm install -g @opum-ai/tasks";

  test.each([
    ["directly in home", []],
    ["in home/node_modules/.bin", ["node_modules", ".bin"]],
  ])("started in home with Opum Tasks only %s", (_title, below) => {
    const project = small();
    const folder = join(project.root, ...below);
    writeRefused(folder);
    expectSentence(
      run({ ...project, home: project.root }, [folder, git.folder]),
      ONLY_IN_PROJECT,
    );
  });

  test("a refused Opum Tasks beside an old quest is not called too old", () => {
    const project = small();
    const inside = join(project.root, "node_modules", ".bin");
    writeRefused(inside);
    expectSentence(
      run(project, [inside, ...withTools("0.15.1")]),
      ONLY_IN_PROJECT,
    );
  });

  test("a quest that did not run is not called too old", async () => {
    const project = small();
    const runner: Runner = {
      ask: async (question) =>
        question.kind === "git"
          ? {
              kind: "ok",
              stdout: question.id === "topLevel-1" ? project.root : "",
            }
          : { kind: "timed-out" },
      stop: async () => {},
    };
    await expect(
      readOnce(project.root, runner, { env: { PATH: toolsPath("0.15.1") } }),
    ).resolves.toEqual({ ok: false, sentence: SENTENCES.timedOut });
  });

  test("started in the root of the disk, the folder is not a Git project", () => {
    const project = small();
    expectSentence(
      run(project, withTools("1.0.1"), parse(project.root).root),
      SENTENCES.notAGitProject,
    );
  });

  test("without Git", () => {
    const project = small();
    expectSentence(
      run(project, [toolsPath("1.0.1")]),
      "Tracker can't find Git. Opum Tasks needs it. Install Git, or add it to PATH.",
    );
  });

  for (const { version, layout } of READERS) {
    test(`${version}: outside a Git project`, () => {
      const project = small(layout);
      rmSync(join(project.root, ".git"), { recursive: true, force: true });
      expectSentence(
        run(project, withTools(version)),
        "This folder isn't in a Git project. Opum Tasks needs one: run git init, then opum-tasks init",
      );
    });

    test(`${version}: not set up in this project`, () => {
      const project = small(layout);
      rmSync(join(project.root, project.dataDirectory, "workspace.toml"));
      expectSentence(
        run(project, withTools(version)),
        "Opum Tasks isn't set up in this project. Set it up: opum-tasks init",
      );
    });

    test(`${version}: a broken record`, () => {
      const project = small(layout);
      writeFileSync(
        join(project.root, project.dataDirectory, "tasks", "DEM-2.json"),
        "{",
      );
      expectSentence(
        run(project, withTools(version)),
        "Opum Tasks reports an invalid record.",
      );
    });
  }

  test("quest is too old for a project with .opum/tasks/", () => {
    expectSentence(
      run(small(), withTools("0.15.1")),
      "This version of Opum Tasks is too old for this project. Update it: npm install -g @opum-ai/tasks",
    );
  });
});

describe("an answer that can't be used is an error, never an empty project", () => {
  // The programs of this computer play no part: the runner is a fake.
  const nothingOnPath = { env: { PATH: "" } };

  /** A runner that answers from a table by the question's id. */
  function fake(root: string, answers: Record<string, Answer>): Runner {
    const lists: Record<string, string> = {
      "taskList-1": "task.list",
      "readyList-1": "task.list",
      "questionList-1": "question.list",
      "decisionList-1": "decision.list",
      "milestoneList-1": "milestone.list",
      "draftList-1": "draft.list",
    };
    return {
      ask: async (question) =>
        answers[question.id] ?? {
          kind: "ok",
          stdout:
            question.kind === "git"
              ? question.id === "topLevel-1"
                ? root
                : ""
              : JSON.stringify({
                  schemaVersion: 1,
                  contractVersion: 1,
                  kind: lists[question.id],
                  data: [],
                }),
        },
      stop: async () => {},
    };
  }

  const cases: ReadonlyArray<readonly [string, Answer, string]> = [
    [
      "cut off",
      { kind: "ok", stdout: '{"schemaVersion":1,' },
      "Tracker can't read what Opum Tasks answered for tasks: the answer is not complete JSON",
    ],
    ["too slow", { kind: "timed-out" }, SENTENCES.timedOut],
    [
      "ended with another error",
      {
        kind: "failed",
        exitCode: 5,
        stderr: JSON.stringify({ message: "  Write\nconflict.  " }),
      },
      "Opum Tasks stopped with an error (exit 5): Write conflict.",
    ],
    [
      "ended with an error and a long message",
      {
        kind: "failed",
        exitCode: 1,
        stderr: JSON.stringify({ message: "x".repeat(500) }),
      },
      `Opum Tasks stopped with an error (exit 1): ${"x".repeat(199)}…`,
    ],
    [
      "ended with an error that names a remote",
      {
        kind: "failed",
        exitCode: 1,
        stderr: JSON.stringify({
          message:
            "Cannot read https://me:token@git.example.invalid/x.git nor git@git.example.invalid:x.git",
        }),
      },
      "Opum Tasks stopped with an error (exit 1): Cannot read (address removed) nor (address removed)",
    ],
    [
      "ended with an error and no message",
      { kind: "failed", exitCode: 1, stderr: "boom" },
      "Opum Tasks stopped with an error (exit 1)",
    ],
    [
      "ended without an exit code",
      { kind: "failed", exitCode: null, stderr: "ended by signal SIGKILL" },
      "Opum Tasks stopped before it finished.",
    ],
    [
      "refused",
      { kind: "refused", reason: "Nothing was started." },
      "Nothing was started.",
    ],
  ];

  for (const [name, answer, sentence] of cases) {
    test(`the task list ${name}`, async () => {
      const project = createProject({ tasks: 40, layout: "new", seed: 32 });
      const result = await readOnce(
        project.root,
        fake(project.root, { "taskList-1": answer }),
        nothingOnPath,
      );
      expect(result).toEqual({ ok: false, sentence });
    });
  }

  test("a failed ready list alone keeps the rest, with the reason given", async () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 33 });
    const result = await readOnce(
      project.root,
      fake(project.root, {
        "readyList-1": {
          kind: "failed",
          exitCode: 6,
          stderr: '{"message":"dependency cycle"}',
        },
      }),
      nothingOnPath,
    );
    expect(result.ok && result.answers.ready).toEqual({
      ok: false,
      reason: "dependency cycle",
    });
  });

  test("a ready list that can't be read is named as such", async () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 34 });
    const result = await readOnce(
      project.root,
      fake(project.root, { "readyList-1": { kind: "ok", stdout: "{" } }),
      nothingOnPath,
    );
    expect(result).toEqual({
      ok: false,
      sentence:
        "Tracker can't read what Opum Tasks answered for the ready list: the answer is not complete JSON",
    });
  });

  test("the error output itself is never shown, so no address in it is", async () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 35 });
    const address = "https://user:token@git.example.invalid/x.git";
    const outputs = [
      `fatal: unable to access '${address}'`,
      JSON.stringify({ error: `unable to access ${address}` }),
    ];
    // The task list stops the run; the ready list alone doesn't.
    for (const [id, exitCode, status] of [
      ["taskList-1", 5, 1],
      ["readyList-1", 6, 0],
    ] as const) {
      for (const stderr of outputs) {
        const shown: string[] = [];
        const code = await main(
          ["--root", project.root, "--json"],
          {
            out: (line) => shown.push(line),
            err: (line) => shown.push(line),
          },
          {
            read: (root) =>
              readOnce(
                root,
                fake(project.root, {
                  [id]: { kind: "failed", exitCode, stderr },
                }),
                nothingOnPath,
              ),
          },
        );
        expect(code).toBe(status);
        expect(shown).not.toEqual([]);
        expect(shown.join("\n")).not.toContain("git.example.invalid");
      }
    }
  });
});
