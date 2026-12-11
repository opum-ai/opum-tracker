import { expect, test } from "bun:test";

import type {
  LoadedRecord,
  LoadedTracker,
} from "../src/application/load-tracker.ts";
import {
  buildOverview,
  criteriaProgress,
  statusBucket,
  statusCounts,
} from "../src/application/overview.ts";
import { record } from "./helpers/records.ts";

function tracker(
  records: readonly LoadedRecord[],
  kind: LoadedTracker["kind"] = "legacy",
): LoadedTracker {
  return {
    root: "/repo",
    kind,
    dataDirectory: kind === "legacy" ? ".quest" : ".opum/tasks",
    records,
  };
}

test("status buckets follow the criteria exactly", () => {
  expect(statusBucket("To Do")).toBe("toDo");
  expect(statusBucket("In Progress")).toBe("inProgress");
  expect(statusBucket("Paused")).toBe("inProgress");
  expect(statusBucket("Done")).toBe("done");
  expect(statusBucket("Closed")).toBe("done");
  expect(statusBucket("Cancelled")).toBe("other");
  expect(statusBucket("Blocked")).toBe("other");
});

test("counts: terminal is Done/Closed/Cancelled; open is everything else", () => {
  const counts = statusCounts([
    record({ id: "OTRK-1", status: "To Do" }),
    record({ id: "OTRK-2", status: "In Progress" }),
    record({ id: "OTRK-3", status: "Paused" }),
    record({ id: "OTRK-4", status: "Done" }),
    record({ id: "OTRK-5", status: "Closed" }),
    record({ id: "OTRK-6", status: "Cancelled" }),
    record({ id: "OTRK-7", status: "Blocked" }),
  ]);
  expect(counts).toEqual({
    total: 7,
    open: 4,
    toDo: 1,
    inProgress: 2,
    done: 2,
    other: 2,
  });
});

test("a bare-string criterion counts toward the total but never toward done", () => {
  const progress = criteriaProgress({
    ...record({ id: "OTRK-1" }).task,
    acceptanceCriteria: [
      { index: 0, text: "a", checked: true },
      "bare string",
      { index: 2, text: "c", checked: false },
    ],
  });
  expect(progress).toEqual({ done: 1, total: 3 });
});

test("recent activity is the 10 newest by updatedAt, newest first, missing last", () => {
  const records = Array.from({ length: 12 }, (_, index) =>
    record({
      id: `OTRK-${index + 1}`,
      updatedAt: `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
    }),
  );
  records.push(record({ id: "OTRK-99" }));
  const overview = buildOverview(tracker(records), "opum-tracker");
  expect(overview.recent).toHaveLength(10);
  expect(overview.recent[0]?.id).toBe("OTRK-12");
  expect(overview.recent.at(-1)?.id).toBe("OTRK-3");
  expect(overview.recent.some((entry) => entry.id === "OTRK-99")).toBe(false);
});

test("labels are distinct counts, most frequent first then alphabetical", () => {
  const overview = buildOverview(
    tracker([
      record({ id: "OTRK-1", labels: ["b", "a"] }),
      record({ id: "OTRK-2", labels: ["a"] }),
      record({ id: "OTRK-3", labels: ["c"] }),
    ]),
    "repo",
  );
  expect(overview.labels).toEqual([
    { label: "a", count: 2 },
    { label: "b", count: 1 },
    { label: "c", count: 1 },
  ]);
});

test("both is surfaced as a conflict and the data directory is reported", () => {
  const overview = buildOverview(
    tracker([record({ id: "OTRK-1" })], "both"),
    "repo",
  );
  expect(overview.conflict).toBe(true);
  expect(overview.dataDirectory).toBe(".opum/tasks");
});

test("none is not a conflict and yields zero counts", () => {
  const overview = buildOverview(tracker([], "none"), "repo");
  expect(overview.conflict).toBe(false);
  expect(overview.counts.total).toBe(0);
  expect(overview.recent).toEqual([]);
  expect(overview.labels).toEqual([]);
});
