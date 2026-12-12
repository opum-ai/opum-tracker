import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TrackerRecordError } from "../src/adapters/records/codec.ts";
import type { LoadedRecord } from "../src/application/load-tracker.ts";
import { loadDecisions } from "../src/application/decisions.ts";
import { record } from "./helpers/records.ts";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function newRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "otrk4-"));
  roots.push(root);
  return root;
}

function decision(overrides: Record<string, unknown> = {}) {
  return {
    id: "DEC-1",
    title: "Accept A",
    outcome: "A is accepted.",
    status: "accepted",
    ...overrides,
  };
}

function question(overrides: Record<string, unknown> = {}) {
  return {
    id: "Q-1",
    title: "Which one?",
    options: [],
    status: "open",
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

async function writeQuestion(
  root: string,
  dataDirectory: string,
  name: string,
  value: unknown,
): Promise<string> {
  const directory = join(root, dataDirectory, "questions");
  await mkdir(directory, { recursive: true });
  const file = join(directory, name);
  await writeFile(file, JSON.stringify(value));
  return file;
}

async function load(
  root: string,
  records: readonly LoadedRecord[] = [],
  dataDirectory = ".quest",
) {
  return loadDecisions(root, dataDirectory, records);
}

test("decisions read planning.json .decisions[] in authored order, with decidedBy and at (AC1, AC4)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".quest", {
    milestones: [],
    decisions: [
      decision({
        id: "DEC-1",
        decidedBy: "operator",
        at: "2026-12-01T00:00:00Z",
        scope: "cross-repo",
      }),
      decision({ id: "DEC-2", status: "proposed", title: "Second" }),
    ],
  });
  const loaded = await load(root);
  expect(loaded.decisions.map((entry) => entry.id)).toEqual(["DEC-1", "DEC-2"]);
  expect(loaded.decisions[0]?.decidedBy).toBe("operator");
  expect(loaded.decisions[0]?.at).toBe("2026-12-01T00:00:00Z");
  expect(loaded.decisions[0]?.scope).toBe("cross-repo");
});

test("a missing planning.json is an empty family, not an error (AC6)", async () => {
  const loaded = await load(await newRoot());
  expect(loaded.decisions).toEqual([]);
});

test("a present planning.json missing the decisions key fails closed, naming the key (RULING B)", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", { milestones: [] });
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    const failure = error as TrackerRecordError;
    expect(failure.file).toBe(file);
    expect(failure.message).toContain('"decisions"');
    expect(failure.message).toContain("required");
  }
});

test("decisions must be an array: null, an object or a string fails closed; [] is the empty family", async () => {
  for (const decisions of [null, {}, "x"]) {
    const root = await newRoot();
    const file = await writePlanning(root, ".quest", { decisions });
    try {
      await load(root);
      throw new Error("expected loadDecisions to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(TrackerRecordError);
      const failure = error as TrackerRecordError;
      expect(failure.file).toBe(file);
      expect(failure.message).toContain("decisions is not an array");
    }
  }

  const empty = await newRoot();
  await writePlanning(empty, ".quest", {
    schemaVersion: 1,
    decisions: [],
  });
  expect((await load(empty)).decisions).toEqual([]);
});

test("malformed planning.json fails closed, naming the file (AC9)", async () => {
  const root = await newRoot();
  await mkdir(join(root, ".quest"), { recursive: true });
  const file = join(root, ".quest", "planning.json");
  await writeFile(file, "{ not json");
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    const failure = error as TrackerRecordError;
    expect(failure.file).toBe(file);
    expect(failure.message).toContain("not valid JSON");
  }
});

test("an invalid decision names its index and does not merge partial data (AC9)", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", {
    decisions: [decision(), decision({ id: "DEC-2", outcome: "" })],
  });
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain("decisions[1]");
  }
});

test("duplicate decision ids fail closed, naming the file", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", {
    decisions: [decision(), decision()],
  });
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain(
      "duplicate decision id DEC-1",
    );
  }
});

test("an unknown schemaVersion in planning.json fails closed, naming the file", async () => {
  const root = await newRoot();
  const file = await writePlanning(root, ".quest", {
    schemaVersion: 2,
    decisions: [],
  });
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain(
      "unknown task record schema version 2",
    );
  }
});

test("only open questions are shown, sorted numerically by id (AC2)", async () => {
  const root = await newRoot();
  await writeQuestion(root, ".quest", "Q-10.json", question({ id: "Q-10" }));
  await writeQuestion(root, ".quest", "Q-2.json", question({ id: "Q-2" }));
  await writeQuestion(
    root,
    ".quest",
    "Q-3.json",
    question({ id: "Q-3", status: "answered" }),
  );
  await writeQuestion(
    root,
    ".quest",
    "Q-4.json",
    question({ id: "Q-4", status: "withdrawn" }),
  );
  const loaded = await load(root);
  expect(loaded.openQuestions.map((entry) => entry.id)).toEqual([
    "Q-2",
    "Q-10",
  ]);
});

test("questions/ ignores dotfiles and non-Q files, and a missing directory is empty (AC2/AC6)", async () => {
  const root = await newRoot();
  const directory = join(root, ".quest", "questions");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, ".write.lock.json"), "{}");
  await writeFile(join(directory, "notes.json"), "{}");
  await writeFile(
    join(directory, "Q-0.json"),
    JSON.stringify(question({ id: "Q-0" })),
  );
  expect((await load(root)).openQuestions).toEqual([]);
});

test("a malformed question file fails closed, naming the file (AC9)", async () => {
  const root = await newRoot();
  const file = await writeQuestion(root, ".quest", "Q-1.json", question());
  await writeFile(file, "{ not json");
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain("not valid JSON");
  }
});

test("an invalid question record fails closed, naming the file (AC9)", async () => {
  const root = await newRoot();
  const file = await writeQuestion(
    root,
    ".quest",
    "Q-1.json",
    question({ status: "maybe" }),
  );
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    expect((error as TrackerRecordError).file).toBe(file);
    expect((error as TrackerRecordError).message).toContain(
      "known question schema",
    );
  }
});

test("duplicate question ids across files fail closed, naming both files", async () => {
  const root = await newRoot();
  const first = await writeQuestion(root, ".quest", "Q-1.json", question());
  const second = await writeQuestion(
    root,
    ".quest",
    "Q-2.json",
    question({ id: "Q-1" }),
  );
  try {
    await load(root);
    throw new Error("expected loadDecisions to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    const failure = error as TrackerRecordError;
    expect(failure.message).toContain("duplicate question id Q-1");
    expect(failure.message).toContain(first);
    expect(failure.message).toContain(second);
  }
});

test("to-dos are exactly To Do and Paused, To Do first then newest first (AC3, AC4)", async () => {
  const records = [
    record({
      id: "OTRK-1",
      status: "Paused",
      updatedAt: "2026-12-03T00:00:00Z",
    }),
    record({
      id: "OTRK-2",
      status: "To Do",
      updatedAt: "2026-12-01T00:00:00Z",
      priority: "high",
      type: "feature",
    }),
    record({
      id: "OTRK-3",
      status: "To Do",
      updatedAt: "2026-12-05T00:00:00Z",
    }),
    record({ id: "OTRK-4", status: "In Progress" }),
    record({ id: "OTRK-5", status: "Done" }),
    record({ id: "OTRK-6", status: "Cancelled" }),
  ];
  const loaded = await load(await newRoot(), records);
  expect(loaded.toDos.map((entry) => entry.id)).toEqual([
    "OTRK-3",
    "OTRK-2",
    "OTRK-1",
  ]);
  expect(loaded.toDos[1]?.priority).toBe("high");
  expect(loaded.toDos[1]?.type).toBe("feature");
  expect(loaded.toDos[0]?.priority).toBeNull();
});

test("a questions path that is a file fails closed, not as an absent family (N3)", async () => {
  const root = await newRoot();
  await mkdir(join(root, ".quest"), { recursive: true });
  await writeFile(join(root, ".quest", "questions"), "not a directory");
  await expect(load(root)).rejects.toThrow(/ENOTDIR/);
});

test("a data directory that is a file fails closed, not as an absent family (N3)", async () => {
  const root = await newRoot();
  await writeFile(join(root, ".quest"), "not a directory");
  await expect(load(root, [], ".quest")).rejects.toThrow(/ENOTDIR/);
});

test("the families are read from the active data directory, here .opum/tasks (AC1)", async () => {
  const root = await newRoot();
  await writePlanning(root, ".opum/tasks", { decisions: [decision()] });
  await writeQuestion(
    root,
    ".opum/tasks",
    "Q-1.json",
    question({ status: "open" }),
  );
  // A stale legacy copy must not be mixed in.
  await writePlanning(root, ".quest", {
    decisions: [decision({ id: "DEC-9" })],
  });
  const loaded = await load(root, [], ".opum/tasks");
  expect(loaded.decisions.map((entry) => entry.id)).toEqual(["DEC-1"]);
  expect(loaded.openQuestions.map((entry) => entry.id)).toEqual(["Q-1"]);
});

test("an empty repository yields three empty families (AC5, AC6)", async () => {
  // AC5 is structural: the only sources are planning.json, questions/ and the
  // loaded records, so a machine-local ~/.opum-operator/todos.json can never
  // contribute. This checks the empty baseline those sources give.
  const loaded = await load(await newRoot());
  expect(loaded).toEqual({ decisions: [], openQuestions: [], toDos: [] });
});
