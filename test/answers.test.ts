// OTRK-18: what a command answered is checked before anything is built from it.
import { describe, expect, test } from "vitest";

import {
  checkAnswer,
  MAX_ERROR_LENGTH,
  MAX_ERRORS,
  TASK_FIELDS,
} from "../src/data/answers.ts";

const TASK = {
  id: "DEM-1",
  aliases: [],
  title: "Build the search box",
  status: "To Do",
  labels: [],
  acceptanceCriteria: [{ index: 0, text: "x", checked: true, position: 1 }],
  updatedAt: null,
  priority: null,
  type: null,
  assignees: null,
  ordinal: null,
  milestoneId: null,
  dependencies: [],
  path: ".opum/tasks/tasks/DEM-1.json",
};

function answer(kind: string, data: unknown[]): string {
  return JSON.stringify({ schemaVersion: 1, contractVersion: 1, kind, data });
}

function errors(stdout: string): readonly string[] {
  const checked = checkAnswer("tasks", stdout);
  expect(checked.ok).toBe(false);
  return checked.ok ? [] : checked.errors;
}

describe("checkAnswer", () => {
  test("a complete answer passes, and so does an extra field", () => {
    const checked = checkAnswer(
      "tasks",
      answer("task.list", [{ ...TASK, somethingNew: 1 }]),
    );
    expect(checked.ok).toBe(true);
    expect(checked.ok ? checked.data[0]?.id : null).toBe("DEM-1");
  });

  test("every field that is asked for must be there, also the empty ones", () => {
    expect(TASK_FIELDS).toEqual(Object.keys(TASK));
    for (const field of TASK_FIELDS) {
      const without: Record<string, unknown> = { ...TASK };
      delete without[field];
      expect(errors(answer("task.list", [without]))[0], field).toContain(
        `data.0.${field}`,
      );
    }
  });

  test("an answer that is cut off, of another kind, of a newer contract or without its list is an error", () => {
    const whole = answer("task.list", [TASK]);
    expect(errors(whole.slice(0, -5))).toEqual([
      "the answer is not complete JSON",
    ]);
    expect(errors("")).toEqual(["the answer is not complete JSON"]);
    expect(errors(answer("draft.list", []))[0]).toContain("kind");
    expect(
      errors(whole.replace('"schemaVersion":1', '"schemaVersion":2'))[0],
    ).toContain("schemaVersion");
    expect(
      errors(
        JSON.stringify({
          schemaVersion: 1,
          contractVersion: 1,
          kind: "task.list",
        }),
      )[0],
    ).toContain("data");
  });

  test("10,000 errors are reported as five, each at most 200 characters", () => {
    const found = errors(
      answer(
        "task.list",
        Array.from({ length: 10_000 }, () => ({ ...TASK, id: 1 })),
      ),
    );
    expect(found).toHaveLength(MAX_ERRORS);
    expect(MAX_ERRORS).toBe(5);
    for (const error of found)
      expect(error.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
    expect(MAX_ERROR_LENGTH).toBe(200);
  });

  test("a decision without `at` stays without it", () => {
    const checked = checkAnswer(
      "decisions",
      answer("decision.list", [
        { id: "DEC-1", title: "t", outcome: "o", status: "proposed" },
      ]),
    );
    expect(checked.ok && "at" in (checked.data[0] ?? {})).toBe(false);
    expect(checked.ok).toBe(true);
  });
});
