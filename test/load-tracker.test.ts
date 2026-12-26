import { afterAll, expect, test } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveDataDirectory } from "../src/adapters/data-directory.ts";
import { TrackerRecordError } from "../src/adapters/records/codec.ts";
import {
  DuplicateTaskIdError,
  type LoadFileSystem,
  loadTracker,
} from "../src/application/load-tracker.ts";
import {
  activeDataDirectory,
  BOTH_PRESENT_READ_NOTICE,
  classifyDataDirectory,
} from "../src/domain/data-directory.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const fixture = (name: string) => join(fixtures, name);

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function emptyRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "otrk2-"));
  roots.push(root);
  return root;
}

/** A structurally complete task record; `extra` overrides or adds fields. */
function fullRecord(
  id: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    aliases: [],
    title: `Task ${id}`,
    status: "To Do",
    acceptanceCriteria: [],
    definitionOfDone: [],
    plan: [],
    implementationNotes: [],
    comments: [],
    labels: [],
    documentation: [],
    dependencies: [],
    blockers: [],
    gates: [],
    gateEvents: [],
    ...extra,
  };
}

async function writeRecord(
  root: string,
  dataDirectory: string,
  location: string,
  name: string,
  id: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const directory = join(root, dataDirectory, location);
  await mkdir(directory, { recursive: true });
  const file = join(directory, name);
  await writeFile(file, JSON.stringify(fullRecord(id, extra)));
  return file;
}

test("classification covers new, legacy, both and none", () => {
  expect(classifyDataDirectory({ hasNew: true, hasLegacy: false })).toBe("new");
  expect(classifyDataDirectory({ hasNew: false, hasLegacy: true })).toBe(
    "legacy",
  );
  expect(classifyDataDirectory({ hasNew: true, hasLegacy: true })).toBe("both");
  expect(classifyDataDirectory({ hasNew: false, hasLegacy: false })).toBe(
    "none",
  );
});

test("the active directory is the legacy one only while a workspace is unmigrated", () => {
  expect(activeDataDirectory("new")).toBe(".opum/tasks");
  expect(activeDataDirectory("both")).toBe(".opum/tasks");
  expect(activeDataDirectory("legacy")).toBe(".quest");
  expect(activeDataDirectory("none")).toBe(".opum/tasks");
});

test("the resolver reads the filesystem for each of the four layouts", async () => {
  expect(await resolveDataDirectory(fixture("none"))).toBe("none");
  expect(await resolveDataDirectory(fixture("legacy"))).toBe("legacy");
  expect(await resolveDataDirectory(fixture("new"))).toBe("new");
  expect(await resolveDataDirectory(fixture("both"))).toBe("both");
});

test("an empty .opum/tasks is new with no records", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".opum", "tasks"), { recursive: true });
  const loaded = await loadTracker(root);
  expect(loaded.kind).toBe("new");
  expect(loaded.records).toEqual([]);
});

test("a .quest with no workspace.toml still loads its records (N4)", async () => {
  const root = await emptyRoot();
  await writeRecord(root, ".quest", "tasks", "OTRK-304.json", "OTRK-304");
  const loaded = await loadTracker(root);
  expect(loaded.kind).toBe("legacy");
  expect(loaded.records.map((entry) => entry.task.id)).toEqual(["OTRK-304"]);
});

test("a file named .quest is not a data directory", async () => {
  const root = await emptyRoot();
  await writeFile(join(root, ".quest"), "not a directory");
  expect(await resolveDataDirectory(root)).toBe("none");
});

test("loads records from tasks, completed and archive/tasks with their location", async () => {
  const loaded = await loadTracker(fixture("locations"));
  expect(loaded.kind).toBe("legacy");
  expect(loaded.dataDirectory).toBe(".quest");
  expect(
    loaded.records.map((entry) => [entry.task.id, entry.location]),
  ).toEqual([
    ["OTRK-107", "tasks"],
    ["OTRK-108", "completed"],
    ["OTRK-109", "archive/tasks"],
  ]);
});

test("on both, reads .opum/tasks and surfaces the conflict instead of picking silently", async () => {
  const warnings: string[] = [];
  const loaded = await loadTracker(fixture("both"), {
    warn: (line) => warnings.push(line),
  });
  expect(loaded.kind).toBe("both");
  expect(loaded.dataDirectory).toBe(".opum/tasks");
  expect(loaded.records.map((entry) => entry.task.id)).toEqual(["OTRK-103"]);
  expect(warnings).toEqual([BOTH_PRESENT_READ_NOTICE]);
});

test("on both with an empty .opum/tasks, reads new (empty) and still warns", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".opum", "tasks"), { recursive: true });
  await writeRecord(root, ".quest", "tasks", "OTRK-302.json", "OTRK-302");
  const warnings: string[] = [];
  const loaded = await loadTracker(root, {
    warn: (line) => warnings.push(line),
  });
  expect(loaded.kind).toBe("both");
  expect(loaded.records).toEqual([]);
  expect(warnings).toEqual([BOTH_PRESENT_READ_NOTICE]);
});

test("on none, returns no records and no conflict", async () => {
  const warnings: string[] = [];
  const loaded = await loadTracker(fixture("none"), {
    warn: (line) => warnings.push(line),
  });
  expect(loaded.kind).toBe("none");
  expect(loaded.records).toEqual([]);
  expect(warnings).toEqual([]);
});

test("a dotfile such as .lifecycle.journal.json is not a record (B1)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest", "tasks"), { recursive: true });
  await writeFile(
    join(root, ".quest", "tasks", ".lifecycle.journal.json"),
    JSON.stringify({ not: "a task" }),
  );
  await writeRecord(root, ".quest", "tasks", "OTRK-303.json", "OTRK-303");
  const loaded = await loadTracker(root);
  expect(loaded.records.map((entry) => entry.task.id)).toEqual(["OTRK-303"]);
});

test("a duplicate id across locations fails closed, naming every file (B2)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest", "tasks"), { recursive: true });
  await mkdir(join(root, ".quest", "completed"), { recursive: true });
  const first = await writeRecord(
    root,
    ".quest",
    "tasks",
    "OTRK-310.json",
    "OTRK-310",
  );
  const second = await writeRecord(
    root,
    ".quest",
    "completed",
    "OTRK-310-copy.json",
    "OTRK-310",
  );
  try {
    await loadTracker(root);
    throw new Error("expected loadTracker to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(DuplicateTaskIdError);
    const failure = error as DuplicateTaskIdError;
    expect(failure.duplicates).toHaveLength(1);
    expect(failure.duplicates[0]?.id).toBe("OTRK-310");
    expect([...(failure.duplicates[0]?.files ?? [])].sort()).toEqual(
      [first, second].sort(),
    );
    expect(failure.message).toContain(first);
    expect(failure.message).toContain(second);
  }
});

test("a duplicate id within one location fails closed too (B2)", async () => {
  const root = await emptyRoot();
  const first = await writeRecord(
    root,
    ".quest",
    "tasks",
    "OTRK-311.json",
    "OTRK-311",
  );
  const second = await writeRecord(
    root,
    ".quest",
    "tasks",
    "OTRK-311-hand-copy.json",
    "OTRK-311",
  );
  try {
    await loadTracker(root);
    throw new Error("expected loadTracker to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(DuplicateTaskIdError);
    const failure = error as DuplicateTaskIdError;
    expect(failure.duplicates[0]?.id).toBe("OTRK-311");
    expect([...(failure.duplicates[0]?.files ?? [])].sort()).toEqual(
      [first, second].sort(),
    );
  }
});

test("a duplicate id in archive/tasks fails closed too (B2)", async () => {
  const root = await emptyRoot();
  const first = await writeRecord(
    root,
    ".quest",
    "tasks",
    "OTRK-312.json",
    "OTRK-312",
  );
  const second = await writeRecord(
    root,
    ".quest",
    "archive/tasks",
    "OTRK-312.json",
    "OTRK-312",
  );
  try {
    await loadTracker(root);
    throw new Error("expected loadTracker to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(DuplicateTaskIdError);
    const failure = error as DuplicateTaskIdError;
    expect(failure.duplicates[0]?.id).toBe("OTRK-312");
    expect([...(failure.duplicates[0]?.files ?? [])].sort()).toEqual(
      [first, second].sort(),
    );
  }
});

test("a file that vanishes mid-scan is re-scanned once, not a raw ENOENT (B2)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest", "tasks"), { recursive: true });
  const tasksDirectory = join(root, ".quest", "tasks");
  const file = join(tasksDirectory, "OTRK-300.json");
  let listings = 0;
  const fs: LoadFileSystem = {
    async readdir(directory) {
      if (directory === tasksDirectory) {
        listings += 1;
        return ["OTRK-300.json"];
      }
      return [];
    },
    async readFile(path) {
      if (path !== file) throw new Error(`unexpected read ${path}`);
      if (listings === 1) {
        const error = new Error("vanished") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return new TextEncoder().encode(JSON.stringify(fullRecord("OTRK-300")));
    },
  };
  const loaded = await loadTracker(root, { fs });
  expect(listings).toBe(2);
  expect(loaded.records.map((entry) => entry.task.id)).toEqual(["OTRK-300"]);
});

test("a symlinked record is read (N3)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest", "tasks"), { recursive: true });
  const target = join(root, "real.json");
  await writeFile(target, JSON.stringify(fullRecord("OTRK-301")));
  await symlink(target, join(root, ".quest", "tasks", "OTRK-301.json"));
  const loaded = await loadTracker(root);
  expect(loaded.records.map((entry) => entry.task.id)).toEqual(["OTRK-301"]);
});

test("ENOTDIR at a location throws instead of reading as empty (N3)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest"), { recursive: true });
  await writeFile(join(root, ".quest", "tasks"), "not a directory");
  await expect(loadTracker(root)).rejects.toThrow(/ENOTDIR/);
});

test("fails closed on an unknown schemaVersion, naming the file and the value", async () => {
  try {
    await loadTracker(fixture("unknown-version"));
    throw new Error("expected loadTracker to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    const failure = error as TrackerRecordError;
    expect(failure.file).toContain("OTRK-105.json");
    expect(failure.message).toContain("unknown task record schema version 2");
    expect(failure.message).toContain("understands version 1");
  }
});

test("fails closed on an unknown $schema version in a structurally complete record (B3)", async () => {
  const root = await emptyRoot();
  const file = await writeRecord(
    root,
    ".quest",
    "tasks",
    "OTRK-200.json",
    "OTRK-200",
    { $schema: "https://example.test/schemas/task-v2.json" },
  );
  try {
    await loadTracker(root);
    throw new Error("expected loadTracker to reject");
  } catch (error) {
    expect(error).toBeInstanceOf(TrackerRecordError);
    const failure = error as TrackerRecordError;
    expect(failure.file).toBe(file);
    expect(failure.message).toContain("unknown task record schema version");
    expect(failure.message).toContain("task-v2.json");
    expect(failure.message).toContain("understands version 1");
  }
});

test("fails closed on malformed JSON", async () => {
  await expect(loadTracker(fixture("malformed"))).rejects.toThrow(
    TrackerRecordError,
  );
  try {
    await loadTracker(fixture("malformed"));
  } catch (error) {
    expect((error as TrackerRecordError).message).toContain("not valid JSON");
    expect((error as TrackerRecordError).file).toContain("OTRK-106.json");
  }
});

test("fails closed on a record that does not match the known schema", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest", "tasks"), { recursive: true });
  await writeFile(
    join(root, ".quest", "tasks", "OTRK-201.json"),
    JSON.stringify({ id: "OTRK-201", status: "To Do" }),
  );
  await expect(loadTracker(root)).rejects.toThrow(TrackerRecordError);
});
