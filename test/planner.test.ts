import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TrackerRecordError } from "../src/adapters/records/codec.ts";
import type { LoadedRecord } from "../src/application/load-tracker.ts";
import { loadPlanner } from "../src/application/planner.ts";
import { record } from "./helpers/records.ts";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function newRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "otrk8-"));
  roots.push(root);
  return root;
}

function milestone(overrides: Record<string, unknown> = {}) {
  return {
    id: "M-1",
    title: "First milestone",
    status: "open",
    taskIds: [],
    ...overrides,
  };
}

async function writePlanning(
  root: string,
  dataDirectory: string,
  value: unknown,
): Promise<string> {
  const directory = join(root, dataDirectory);
  await mkdir(directory, { recursive: true });
  const file = join(directory, "planning.json");
  await writeFile(file, JSON.stringify(value));
  return file;
}

async function load(
  root: string,
  records: readonly LoadedRecord[] = [],
  dataDirectory = ".quest",
) {
  return loadPlanner(root, dataDirectory, records);
}

test("milestones read planning.json .milestones[] in authored order (AC1/AC2)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".quest", {
    decisions: [],
    milestones: [
      milestone({
        id: "M-1",
        title: "One",
        status: "open",
        description: "Ship it.",
      }),
      milestone({ id: "M-2", title: "Two", status: "closed" }),
    ],
  });
  const loaded = await load(root);
  expect(loaded.milestones.map((entry) => entry.id)).toEqual(["M-1", "M-2"]);
  expect(loaded.milestones[0]?.title).toBe("One");
  // Status is rendered exactly as stored, with no normalised vocabulary.
  expect(loaded.milestones[0]?.status).toBe("open");
  expect(loaded.milestones[1]?.status).toBe("closed");
  expect(loaded.milestones[0]?.description).toBe("Ship it.");
  expect(loaded.milestones[1]?.description).toBeNull();
});

test("a milestone's taskIds resolve in file order to current statuses (AC3)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".quest", {
    milestones: [
      milestone({
        taskIds: ["OTRK-2", "OTRK-1"],
      }),
    ],
  });
  const records = [
    record({ id: "OTRK-1", status: "To Do", title: "First" }),
    record({ id: "OTRK-2", status: "Done", title: "Second" }),
  ];
  const loaded = await load(root, records);
  const tasks = loaded.milestones[0]?.tasks ?? [];
  expect(tasks.map((task) => task.id)).toEqual(["OTRK-2", "OTRK-1"]);
  expect(tasks[0]?.status).toBe("Done");
  expect(tasks[1]?.status).toBe("To Do");
  expect(tasks.every((task) => task.missing === false)).toBe(true);
});

test("a taskId that resolves to no record is marked missing and does not fail (AC4)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".quest", {
    milestones: [milestone({ taskIds: ["OTRK-1", "OTRK-99"] })],
  });
  const loaded = await load(root, [record({ id: "OTRK-1", status: "To Do" })]);
  const tasks = loaded.milestones[0]?.tasks ?? [];
  expect(tasks.map((task) => task.missing)).toEqual([false, true]);
  expect(tasks[1]?.id).toBe("OTRK-99");
  expect(tasks[1]?.status).toBeNull();
});

test("an empty milestones array is the first-class empty state (AC5)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".quest", { milestones: [] });
  expect((await load(root)).milestones).toEqual([]);

  const explicit = await newRoot();
  await writePlanning(explicit, ".quest", {
    schemaVersion: 1,
    milestones: [],
  });
  expect((await load(explicit)).milestones).toEqual([]);
});

test("milestones must be an array: null, an object or a string fails closed", async () => {
  for (const milestones of [null, {}, "x"]) {
    const root = await newRoot();
    const file = await writePlanning(root, ".quest", { milestones });
    try {
      await load(root);
      throw new Error("expected loadPlanner to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(TrackerRecordError);
      const failure = error as TrackerRecordError;
      expect(failure.file).toBe(file);
      expect(failure.message).toContain("milestones is not an array");
    }
  }
});

test("an absent planning.json is an empty list, not an error (AC6)", async () => {
  expect((await load(await newRoot())).milestones).toEqual([]);
});

test("a present planning.json missing the milestones key fails closed, naming the key (RULING B)", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", { decisions: [] });
  try {
    await load(root);
    throw new Error("expected loadPlanner to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    const failure = error as TrackerRecordError;
    expect(failure.file).toBe(file);
    expect(failure.message).toContain('"milestones"');
    expect(failure.message).toContain("required");
  }
});

test("a non-array, non-string or empty taskId fails closed, naming the entry", async () => {
  for (const taskIds of ["OTRK-1", [1], [""]]) {
    const root = await newRoot();
    const file = await writePlanning(root, ".quest", {
      milestones: [milestone({ taskIds })],
    });
    try {
      await load(root);
      throw new Error("expected loadPlanner to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(TrackerRecordError);
      expect((error as TrackerRecordError).file).toBe(file);
      expect((error as TrackerRecordError).message).toContain("milestones[0]");
    }
  }
});

test("duplicate taskIds stay rendered, not collapsed (parity with Decisions)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".quest", {
    milestones: [milestone({ taskIds: ["OTRK-1", "OTRK-1"] })],
  });
  const loaded = await load(root, [record({ id: "OTRK-1" })]);
  expect(loaded.milestones[0]?.tasks.map((task) => task.id)).toEqual([
    "OTRK-1",
    "OTRK-1",
  ]);
});

test("a malformed milestone names its index and file (AC6)", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", {
    milestones: [milestone(), milestone({ id: "M-2", status: "done" })],
  });
  try {
    await load(root);
    throw new Error("expected loadPlanner to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain("milestones[1]");
    expect((error as TrackerRecordError).message).toContain(
      "known milestone schema",
    );
  }
});

test("a non-array milestones value fails closed, naming the file", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", { milestones: {} });
  try {
    await load(root);
    throw new Error("expected loadPlanner to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain(
      "milestones is not an array",
    );
  }
});

test("duplicate milestone ids fail closed, naming the file", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", {
    milestones: [milestone(), milestone()],
  });
  try {
    await load(root);
    throw new Error("expected loadPlanner to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain(
      "duplicate milestone id M-1",
    );
  }
});

test("an unknown schemaVersion in planning.json fails closed, naming the file", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", {
    schemaVersion: 2,
    milestones: [],
  });
  try {
    await load(root);
    throw new Error("expected loadPlanner to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain(
      "unknown task record schema version 2",
    );
  }
});

test("milestones are read from the active data directory, here .opum/tasks (AC8)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".opum/tasks", {
    milestones: [milestone({ id: "M-1" })],
  });
  await writePlanning(root, ".quest", {
    milestones: [milestone({ id: "M-9" })],
  });
  const loaded = await load(root, [], ".opum/tasks");
  expect(loaded.milestones.map((entry) => entry.id)).toEqual(["M-1"]);
});
