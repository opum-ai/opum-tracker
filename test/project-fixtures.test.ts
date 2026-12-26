// OTRK-18, slice A3: the example projects and the published tools the tests
// read them with.
//
//   - createProject builds a real Git repository with invented, believable
//     records; the same seed gives the same bytes.
//   - Opum Tasks 1.0.0 and 1.0.1 (for the .opum/tasks/ layout) and quest
//     0.15.1 (for the .quest/ layout) read all records of a project with 40
//     and with 2,000 tasks. The tools are installed outside the repository by
//     scripts/install-test-tools.mjs; without them a test fails with the
//     install sentence, it never skips.
//
// The disk has only a few GB free: every project is deleted after each test,
// also when the test failed, and only one 2,000-task project exists at a time
// (the determinism test deletes the first run before it makes the second).
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";

import {
  cleanupProjects,
  createProject,
  lockLargeProjects,
  type Project,
  unlockLargeProjects,
} from "./helpers/project.ts";
import { runTool, toolsPath, type ToolVersion } from "./helpers/tools.ts";

beforeAll(lockLargeProjects, 600_000);
afterEach(() => {
  cleanupProjects();
});
afterAll(unlockLargeProjects);

/** Every version with the layout it reads. */
const READERS = [
  { version: "1.0.0", layout: "new" },
  { version: "1.0.1", layout: "new" },
  { version: "0.15.1", layout: "legacy" },
] as const satisfies ReadonlyArray<{
  version: ToolVersion;
  layout: "new" | "legacy";
}>;

const SIZES = [40, 2000] as const;

/** Writing and reading 2,000 records takes far longer than the runner's default
 * five seconds on a slow disk; one tool run alone may take a minute. */
const LARGE_PROJECT_MS = 240_000;

/** Every authored file of the project except .git, with its bytes, hashed in
 * path order. Two projects give the same digest exactly when the same bytes
 * stand in the same places. .git is skipped: its index stores file times, so
 * it can never be byte-identical; the records are what must not drift. */
function hashProject(project: Project): string {
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (name === ".git" && folder === project.root) continue;
      if (statSync(path).isDirectory()) walk(path);
      else files.push(relative(project.root, path));
    }
  };
  walk(project.root);
  files.sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file}\0`);
    hash.update(readFileSync(join(project.root, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function jsonData(run: { status: number | null; stdout: string }): unknown[] {
  const parsed = JSON.parse(run.stdout) as { data: unknown };
  return (Array.isArray(parsed.data) ? parsed.data : []) as unknown[];
}

describe("createProject", () => {
  for (const tasks of SIZES) {
    for (const layout of ["new", "legacy"] as const) {
      test(
        `the same seed gives the same bytes: ${tasks} tasks, ${layout} layout`,
        () => {
          const first = hashProject(createProject({ tasks, layout, seed: 7 }));
          // Delete before the second run: only one 2,000-task project at a time.
          cleanupProjects();
          const second = hashProject(createProject({ tasks, layout, seed: 7 }));
          expect(second).toBe(first);
        },
        LARGE_PROJECT_MS,
      );
    }
  }

  test(
    'every title is invented and believable, never a bare "Task 1"',
    () => {
      const project = createProject({ tasks: 2000, layout: "new", seed: 3 });
      const titles: string[] = [];
      for (const folder of ["tasks", "completed", "archive/tasks"]) {
        const directory = join(project.root, project.dataDirectory, folder);
        for (const name of readdirSync(directory)) {
          const parsed = JSON.parse(
            readFileSync(join(directory, name), "utf8"),
          ) as { title: string };
          titles.push(parsed.title);
        }
      }
      expect(titles).toHaveLength(2000);
      expect(new Set(titles).size).toBe(2000);
      for (const title of titles) {
        expect(title.length).toBeGreaterThan(8);
        expect(title).not.toMatch(/^Task\s*\d+$/i);
        // A title reads like a real piece of work: a capital verb, then words.
        expect(title).toMatch(/^[A-Z][a-z]+ the /);
      }
    },
    LARGE_PROJECT_MS,
  );

  test("it is a real Git repository with a commit", () => {
    const project = createProject({ tasks: 40, layout: "new", seed: 1 });
    expect(existsSync(join(project.root, ".git"))).toBe(true);
    const head = readFileSync(join(project.root, ".git", "HEAD"), "utf8");
    expect(head).toContain("refs/heads/main");
  });
});

describe("every published version reads all records of both sizes", () => {
  for (const { version, layout } of READERS) {
    for (const tasks of SIZES) {
      test(
        `${version} reads a ${layout} project with ${tasks} tasks`,
        async () => {
          const project = createProject({ tasks, layout, seed: 11 });
          const run = (args: readonly string[]) =>
            runTool(version, args, {
              project: project.root,
              home: project.home,
            });

          const listed = await run([
            "task",
            "list",
            "--include-archived",
            "--fields",
            "id",
            "--json",
          ]);
          expect(listed.status, listed.stderr).toBe(0);
          expect(jsonData(listed)).toHaveLength(project.taskCount);

          const ready = await run([
            "task",
            "list",
            "--ready",
            "--fields",
            "id",
            "--json",
          ]);
          expect(ready.status, ready.stderr).toBe(0);
          expect(jsonData(ready)).toHaveLength(project.readyCount);

          const questions = await run(["question", "list", "--json"]);
          expect(questions.status, questions.stderr).toBe(0);
          expect(jsonData(questions)).toHaveLength(project.questionCount);

          const decisions = await run(["decision", "list", "--json"]);
          expect(decisions.status, decisions.stderr).toBe(0);
          const decisionData = jsonData(decisions);
          expect(decisionData).toHaveLength(project.decisionCount);
          // The outcome is the one field a decision must always carry; leaving
          // it out of the generator is the break of this slice.
          for (const decision of decisionData) {
            const outcome = (decision as { outcome: unknown }).outcome;
            expect(typeof outcome).toBe("string");
            expect((outcome as string).length).toBeGreaterThan(0);
          }

          const milestones = await run([
            "milestone",
            "list",
            "--include-archived",
            "--json",
          ]);
          expect(milestones.status, milestones.stderr).toBe(0);
          expect(jsonData(milestones)).toHaveLength(project.milestoneCount);

          const drafts = await run(["draft", "list", "--json"]);
          expect(drafts.status, drafts.stderr).toBe(0);
          expect(jsonData(drafts)).toHaveLength(project.draftCount);
        },
        LARGE_PROJECT_MS,
      );
    }
  }

  for (const { version, layout } of READERS) {
    test(`${version} reads a looped ${layout} project; the ready list fails`, async () => {
      const project = createProject({ tasks: 40, layout, seed: 5, loop: true });
      const run = (args: readonly string[]) =>
        runTool(version, args, { project: project.root, home: project.home });

      const listed = await run([
        "task",
        "list",
        "--include-archived",
        "--fields",
        "id",
        "--json",
      ]);
      expect(listed.status, listed.stderr).toBe(0);
      expect(jsonData(listed)).toHaveLength(40);

      const ready = await run([
        "task",
        "list",
        "--ready",
        "--fields",
        "id",
        "--json",
      ]);
      expect(ready.status).toBe(6);
      // Tracker shows only this field of an error.
      const { message } = JSON.parse(ready.stderr) as { message?: unknown };
      expect(message).toContain("cycle");
    });
  }
});

describe("the tools themselves", () => {
  test("without the tools the helper fails with the install sentence; it never skips", () => {
    const before = process.env.OPUM_TEST_TOOLS;
    process.env.OPUM_TEST_TOOLS = join(
      tmpdir(),
      `no-tools-${Math.random().toString(36).slice(2)}`,
    );
    try {
      expect(() => toolsPath("1.0.1")).toThrow(
        /node scripts\/install-test-tools\.mjs/,
      );
    } finally {
      if (before === undefined) delete process.env.OPUM_TEST_TOOLS;
      else process.env.OPUM_TEST_TOOLS = before;
    }
  });
});
