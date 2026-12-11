import { expect, test } from "bun:test";

import {
  buildIssueRows,
  matchesSearch,
  matchesStatusFilter,
  searchHaystack,
  statusToken,
  visibleLabels,
} from "../src/application/issues.ts";
import { record } from "./helpers/records.ts";

test("rows are non-terminal first, then newest first", () => {
  const rows = buildIssueRows([
    record({ id: "OTRK-1", status: "Done", updatedAt: "2026-12-09T00:00:00Z" }),
    record({
      id: "OTRK-2",
      status: "To Do",
      updatedAt: "2026-12-01T00:00:00Z",
    }),
    record({
      id: "OTRK-3",
      status: "In Progress",
      updatedAt: "2026-12-05T00:00:00Z",
    }),
    record({ id: "OTRK-4", status: "To Do" }),
  ]);
  expect(rows.map((row) => row.id)).toEqual([
    "OTRK-3",
    "OTRK-2",
    "OTRK-4",
    "OTRK-1",
  ]);
});

test("security is security or consent", () => {
  const rows = buildIssueRows([
    record({ id: "OTRK-1", labels: ["security"] }),
    record({ id: "OTRK-2", labels: ["consent"] }),
    record({ id: "OTRK-3", labels: ["docs"] }),
  ]);
  expect(rows.map((row) => row.security)).toEqual([true, true, false]);
});

test("at most three labels are shown, with the security marker separate", () => {
  const [row] = buildIssueRows([
    record({
      id: "OTRK-1",
      labels: ["security", "a", "b", "c", "d"],
    }),
  ]);
  expect(row).toBeDefined();
  if (row === undefined) return;
  expect(visibleLabels(row)).toEqual(["a", "b", "c"]);
});

test("status tokens and filters", () => {
  expect(statusToken("To Do")).toBe("todo");
  expect(statusToken("Paused")).toBe("inprogress");
  expect(statusToken("Closed")).toBe("done");
  expect(statusToken("Cancelled")).toBe("other");

  const todo = buildIssueRows([record({ id: "OTRK-1", status: "To Do" })])[0];
  const done = buildIssueRows([record({ id: "OTRK-2", status: "Done" })])[0];
  const cancelled = buildIssueRows([
    record({ id: "OTRK-3", status: "Cancelled" }),
  ])[0];
  expect(todo && matchesStatusFilter(todo, "open")).toBe(true);
  expect(todo && matchesStatusFilter(todo, "To Do")).toBe(true);
  expect(done && matchesStatusFilter(done, "open")).toBe(false);
  expect(done && matchesStatusFilter(done, "Done")).toBe(true);
  expect(done && matchesStatusFilter(done, "all")).toBe(true);
  expect(cancelled && matchesStatusFilter(cancelled, "open")).toBe(false);
  expect(cancelled && matchesStatusFilter(cancelled, "Done")).toBe(false);
});

test("search is case-insensitive over id, title and labels", () => {
  const [row] = buildIssueRows([
    record({ id: "OTRK-17", title: "Fix the Widget", labels: ["Backend"] }),
  ]);
  if (row === undefined) throw new Error("row missing");
  expect(matchesSearch(row, "otrk-17")).toBe(true);
  expect(matchesSearch(row, "WIDGET")).toBe(true);
  expect(matchesSearch(row, "backend")).toBe(true);
  expect(matchesSearch(row, "nope")).toBe(false);
  expect(matchesSearch(row, "  ")).toBe(true);
  expect(searchHaystack(row)).toContain("otrk-17");
});

test("search does not match across field boundaries ('1 fix')", () => {
  const [row] = buildIssueRows([
    record({ id: "OTRK-1", title: "Fix the bug" }),
  ]);
  if (row === undefined) throw new Error("row missing");
  expect(matchesSearch(row, "1 fix")).toBe(false);
  expect(matchesSearch(row, "fix")).toBe(true);
});

test("criteria and the date part are projected", () => {
  const [row] = buildIssueRows([
    record({
      id: "OTRK-1",
      updatedAt: "2026-12-11T22:00:00.000Z",
      acceptanceCriteria: [{ index: 0, text: "a", checked: true }],
    }),
  ]);
  if (row === undefined) throw new Error("row missing");
  expect(row.criteria).toEqual({ done: 1, total: 1 });
  expect(row.updatedDate).toBe("2026-12-11");
});
