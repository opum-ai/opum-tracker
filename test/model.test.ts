// OTRK-18: src/model, from the answers to what is shown.
import { expect, test } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { findLoops } from "../src/model/loop.ts";
import type { Answers, TaskRow } from "../src/model/records.ts";
import { buildView } from "../src/model/view.ts";

function task(
  id: string,
  dependencies: string[] = [],
  folder = "tasks",
): TaskRow {
  return {
    id,
    title: `Build ${id}`,
    status: "To Do",
    labels: [],
    acceptanceCriteria: ["bare", { checked: true }],
    updatedAt: null,
    priority: null,
    type: null,
    assignees: null,
    ordinal: null,
    milestoneId: null,
    dependencies,
    path: `.opum/tasks/${folder}/${id}.json`,
  };
}

function answers(
  tasks: TaskRow[],
  ready: Answers["ready"] = { ok: true, ids: ["DEM-1"] },
): Answers {
  return {
    tasks,
    ready,
    questions: [],
    decisions: [],
    milestones: [],
    drafts: [],
  };
}

test("loops are found, also a task that waits for itself; a chain is none", () => {
  expect(
    findLoops([
      task("DEM-1"),
      task("DEM-2", ["DEM-1", "DEM-10"]),
      task("DEM-10", ["DEM-3"]),
      task("DEM-3", ["DEM-2"]),
      task("DEM-4", ["DEM-4"]),
      task("DEM-5", ["DEM-999"]),
    ]),
  ).toEqual([["DEM-2", "DEM-3", "DEM-10"], ["DEM-4"]]);
});

test("a chain of 20,000 tasks does not overflow", () => {
  const chain = Array.from({ length: 20_000 }, (_, index) =>
    task(`DEM-${index + 1}`, index === 0 ? [] : [`DEM-${index}`]),
  );
  expect(findLoops(chain.reverse())).toEqual([]);
});

test("a loop gives no ready list, whatever was answered", () => {
  const looped = [task("DEM-1", ["DEM-2"]), task("DEM-2", ["DEM-1"])];
  expect(buildView(answers(looped)).ready).toEqual({
    loop: [["DEM-1", "DEM-2"]],
  });
});

test("without a ready list the view says why: a missing task, or the reason given", () => {
  const failed = { ok: false, reason: "something else" } as const;
  expect(
    buildView(answers([task("DEM-1", ["DEM-999"])], failed)).ready,
  ).toEqual({
    unavailable:
      "DEM-1 waits for DEM-999, which doesn't exist. Until that's fixed, Opum Tasks gives no ready list.",
  });
  expect(buildView(answers([task("DEM-1")], failed)).ready).toEqual({
    unavailable: "Opum Tasks gives no ready list: something else",
  });
  // Without a message the sentence stands alone.
  expect(
    buildView({ ...answers([]), ready: { ok: false, reason: "" } }).ready,
  ).toEqual({
    unavailable: "Opum Tasks gives no ready list.",
  });
  expect(buildView(answers([task("DEM-1")])).ready).toEqual({
    ids: ["DEM-1"],
  });
});

test("a dependency written as an alias, or in other letters, isn't missing", () => {
  const failed = { ok: false, reason: "something else" } as const;
  const tasks = [
    { ...task("DEM-1"), aliases: ["OLD-7"] },
    task("DEM-2", ["OLD-7"]),
    task("DEM-3", ["old-7", "dem-2"]),
  ];
  expect(buildView(answers(tasks, failed)).ready).toEqual({
    unavailable: "Opum Tasks gives no ready list: something else",
  });
  expect(
    buildView(answers([...tasks, task("DEM-4", ["OLD-8"])], failed)).ready,
  ).toEqual({
    unavailable:
      "DEM-4 waits for OLD-8, which doesn't exist. Until that's fixed, Opum Tasks gives no ready list.",
  });
  expect(JSON.stringify(buildView(answers(tasks)).tasks)).not.toContain(
    "aliases",
  );
});

test("a loop through an alias is a loop", () => {
  const looped = [
    { ...task("DEM-1", ["DEM-2"]), aliases: ["OLD-7"] },
    task("DEM-2", ["old-7"]),
  ];
  expect(buildView(answers(looped)).ready).toEqual({
    loop: [["DEM-1", "DEM-2"]],
  });
});

test("criteria are only counted, and tasks come in file order", () => {
  const view = buildView(
    answers([
      task("DEM-2"),
      task("DEM-1", [], "completed"),
      task("DEM-10"),
      task("DEM-3", [], "archive/tasks"),
    ]),
  );
  expect(view.tasks.map((row) => [row.id, row.location])).toEqual([
    ["DEM-10", "tasks"],
    ["DEM-2", "tasks"],
    ["DEM-1", "completed"],
    ["DEM-3", "archive/tasks"],
  ]);
  expect(view.tasks[0]?.criteria).toEqual({ done: 1, total: 2 });
  expect(JSON.stringify(view)).not.toContain("bare");
});

test("src/model imports nothing outside itself", () => {
  const model = resolve("src/model");
  const files = readdirSync(model, { recursive: true, encoding: "utf8" });
  let imports = 0;
  for (const file of files) {
    const text = readFileSync(join(model, file), "utf8");
    for (const match of text.matchAll(
      /(?:from|import\()\s*["']([^"']+)["']/g,
    )) {
      imports += 1;
      const target = match[1] ?? "";
      expect(target, `${file} imports ${target}`).toMatch(/^\./);
      expect(
        resolve(dirname(join(model, file)), target).startsWith(model),
        `${file} imports ${target}`,
      ).toBe(true);
    }
  }
  expect(files.length).toBeGreaterThanOrEqual(4);
  expect(imports).toBeGreaterThan(0);
});
