import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveDataDirectory } from "../src/adapters/data-directory.ts";
import { TrackerRecordError } from "../src/adapters/records/codec.ts";
import { loadTracker } from "../src/application/load-tracker.ts";
import {
  activeDataDirectory,
  BOTH_PRESENT_READ_NOTICE,
  classifyDataDirectory,
} from "../src/domain/data-directory.ts";

const fixtures = join(import.meta.dir, "fixtures");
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

test("on none, returns no records and no conflict", async () => {
  const warnings: string[] = [];
  const loaded = await loadTracker(fixture("none"), {
    warn: (line) => warnings.push(line),
  });
  expect(loaded.kind).toBe("none");
  expect(loaded.records).toEqual([]);
  expect(warnings).toEqual([]);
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

test("fails closed on an unknown version declared only in $schema", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest", "tasks"), { recursive: true });
  await writeFile(
    join(root, ".quest", "tasks", "OTRK-200.json"),
    JSON.stringify({
      $schema: "https://example.test/schemas/task-v2.json",
      id: "OTRK-200",
      title: "v2",
      status: "To Do",
    }),
  );
  await expect(loadTracker(root)).rejects.toThrow(TrackerRecordError);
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
