// OTRK-18, spec test 7 (first part): the tracker uses only a fixed list of
// read commands. Nothing outside the list can be started — the Question type
// is branded, only the factory in src/data/commands.ts can build one — and
// every entry of the list is compared here with its complete arguments, written
// out. An entry without an expectation fails, so a command cannot be added or
// changed unnoticed.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  COMMANDS,
  type Question,
  type QuestionKind,
} from "../src/data/commands.ts";

interface Expectation {
  readonly build: () => Question;
  readonly kind: QuestionKind;
  readonly id: string;
  readonly args: readonly string[];
}

const EXPECTED: Readonly<Record<string, Expectation>> = {
  taskList: {
    build: () => COMMANDS.taskList(["id", "status"]),
    kind: "tasks",
    id: "taskList-1",
    args: [
      "task",
      "list",
      "--include-archived",
      "--fields",
      "id,status",
      "--json",
    ],
  },
  readyTasks: {
    build: () => COMMANDS.readyTasks(),
    kind: "tasks",
    id: "readyList-1",
    args: ["task", "list", "--ready", "--fields", "id", "--json"],
  },
  questionList: {
    build: () => COMMANDS.questionList(),
    kind: "tasks",
    id: "questionList-1",
    args: ["question", "list", "--json"],
  },
  decisionList: {
    build: () => COMMANDS.decisionList(),
    kind: "tasks",
    id: "decisionList-1",
    args: ["decision", "list", "--json"],
  },
  milestoneList: {
    build: () => COMMANDS.milestoneList(),
    kind: "tasks",
    id: "milestoneList-1",
    args: ["milestone", "list", "--include-archived", "--json"],
  },
  draftList: {
    build: () => COMMANDS.draftList(),
    kind: "tasks",
    id: "draftList-1",
    args: ["draft", "list", "--json"],
  },
  taskView: {
    build: () => COMMANDS.taskView("DEM-1"),
    kind: "tasks",
    id: "taskView-1",
    args: ["task", "view", "DEM-1", "--json"],
  },
  contextExport: {
    build: () => COMMANDS.contextExport(),
    kind: "context",
    id: "docsExport-1",
    args: ["export", "--json"],
  },
  contextCheck: {
    build: () => COMMANDS.contextCheck(),
    kind: "context",
    id: "docsCheck-1",
    args: ["check", "--json"],
  },
  contextQuery: {
    build: () => COMMANDS.contextQuery("night theme"),
    kind: "context",
    id: "docsQuery-1",
    args: ["query", "--json", "--", "night theme"],
  },
  contextGraph: {
    build: () => COMMANDS.contextGraph(),
    kind: "context",
    id: "docsGraph-1",
    args: ["graph", "--json"],
  },
  releaseTag: {
    build: () => COMMANDS.releaseTag("%(refname:short)"),
    kind: "git",
    id: "releaseTag-1",
    args: [
      "--no-optional-locks",
      "for-each-ref",
      "--count=1",
      "--sort=-creatordate",
      "--format=%(refname:short)",
      "refs/tags",
    ],
  },
  topLevel: {
    build: () => COMMANDS.topLevel(),
    kind: "git",
    id: "topLevel-1",
    args: ["--no-optional-locks", "rev-parse", "--show-toplevel"],
  },
  branchList: {
    build: () => COMMANDS.branchList(),
    kind: "git",
    id: "branchList-1",
    args: [
      "--no-optional-locks",
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      "refs/heads",
    ],
  },
  worktreeList: {
    build: () => COMMANDS.worktreeList(),
    kind: "git",
    id: "worktreeList-1",
    args: ["--no-optional-locks", "worktree", "list"],
  },
  commitLog: {
    build: () => COMMANDS.commitLog(),
    kind: "git",
    id: "commitLog-1",
    args: ["--no-optional-locks", "log"],
  },
  worktreeStatus: {
    build: () => COMMANDS.worktreeStatus(),
    kind: "git",
    id: "worktreeStatus-1",
    args: ["--no-optional-locks", "status"],
  },
  tagList: {
    build: () => COMMANDS.tagList(),
    kind: "git",
    id: "tagList-1",
    args: ["--no-optional-locks", "tag"],
  },
};

test("the fixed list is frozen", () => {
  expect(Object.isFrozen(COMMANDS)).toBe(true);
});

test("every entry of the list builds exactly the written-out command", () => {
  expect(Object.keys(COMMANDS)).toEqual(Object.keys(EXPECTED));
  for (const name of Object.keys(COMMANDS)) {
    const expected = EXPECTED[name];
    if (expected === undefined) throw new Error(`no expectation for ${name}`);
    const question = expected.build();
    expect(
      { kind: question.kind, id: question.id, args: question.args },
      name,
    ).toEqual({ kind: expected.kind, id: expected.id, args: expected.args });
    expect(Object.isFrozen(question), name).toBe(true);
    expect(Object.isFrozen(question.args), name).toBe(true);
  }
});

test("a text that is not an id builds no question", () => {
  for (const text of [
    "--help",
    "-x",
    "",
    "DEM-1\n",
    "DEM-1\n--help",
    "\nDEM-1",
    "DEM 1",
    " DEM-1",
    "DEM-0",
    "DEM-01",
    "DEM",
    // An alias with a dot is kept by Opum Tasks, but it is not the id.
    "ABC-1.2",
  ]) {
    expect(() => COMMANDS.taskView(text), JSON.stringify(text)).toThrow(
      /is not a task id\. An id is a name, a hyphen and a number/,
    );
  }
});

test("ids of all kinds build their question", () => {
  for (const id of [
    "DEM-1",
    "OTRK-18",
    "a1-205",
    "M-3",
    "DEC-12",
    "Q-7",
    "D-4",
  ]) {
    expect(COMMANDS.taskView(id).args).toEqual(["task", "view", id, "--json"]);
  }
});

test("words from a user come after --: a search text can never become an option", () => {
  const question = COMMANDS.contextQuery("--help");
  const dash = question.args.indexOf("--");
  expect(dash).toBeGreaterThan(0);
  // The word is one argument of its own; nothing after it either.
  expect(question.args.slice(dash + 1)).toEqual(["--help"]);
});

test("the test tools come from the public registry, also for their own scope", () => {
  const script = readFileSync(
    join(import.meta.dirname, "..", "scripts", "install-test-tools.mjs"),
    "utf8",
  );
  expect(script).toContain('"--registry=https://registry.npmjs.org/"');
  expect(script).toContain('"--@opum-ai:registry=https://registry.npmjs.org/"');
});
