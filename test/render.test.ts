import { expect, test } from "bun:test";

import { buildIssueRows } from "../src/application/issues.ts";
import type { LoadedRecord } from "../src/application/load-tracker.ts";
import { buildOverview } from "../src/application/overview.ts";
import { BOTH_PRESENT_READ_NOTICE } from "../src/domain/data-directory.ts";
import { escapeHtml, renderPage } from "../src/server/render.ts";
import { record } from "./helpers/records.ts";

function page(
  records: readonly LoadedRecord[],
  kind: "new" | "legacy" | "both" | "none" = "legacy",
): string {
  const loaded = {
    root: "/repo",
    kind,
    dataDirectory: kind === "legacy" ? ".quest" : ".opum/tasks",
    records,
  };
  return renderPage({
    overview: buildOverview(loaded, "opum-tracker"),
    issues: buildIssueRows(records),
  });
}

test("the page has both tabs, the repository and the data directory", () => {
  const html = page([record({ id: "OTRK-1", title: "First task" })]);
  expect(html).toContain(">Overview<");
  expect(html).toContain(">Issues<");
  expect(html).toContain("opum-tracker");
  expect(html).toContain(".quest");
  expect(html).toContain("OTRK-1");
  expect(html).toContain("First task");
});

test("every record-derived value is escaped", () => {
  const html = page([
    record({
      id: "OTRK-1",
      title: `<script>alert(1)</script> & "quoted"`,
      labels: [`<b>bold</b>`],
    }),
  ]);
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("&amp; &quot;quoted&quot;");
  expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
  expect(html).not.toContain("<script>alert");
  expect(html).not.toContain("<b>bold</b>");
});

test("escapeHtml covers the five characters", () => {
  expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
});

test("a hostile value is HTML-escaped, including bidi and C1 controls", () => {
  const hostile = `<script>‮\u009b`;
  const html = page([record({ id: "OTRK-1", title: hostile })]);
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("&#x202E;");
  expect(html).toContain("&#x9B;");
  expect(html).not.toContain(hostile);
});

test("the both-present conflict is a visible banner", () => {
  const html = page([record({ id: "OTRK-1" })], "both");
  expect(html).toContain(escapeHtml(BOTH_PRESENT_READ_NOTICE));
});

test("at most 100 rows are visible and the rest are hidden", () => {
  const records = Array.from({ length: 150 }, (_, index) =>
    record({ id: `OTRK-${index + 1}` }),
  );
  const html = page(records);
  expect(html).toContain('data-index="99">');
  expect(html).toContain('data-index="100" hidden>');
  expect(html).toContain('data-index="149" hidden>');
  expect(html).toContain("Show 200 more");
});

test("the security marker appears for security and consent", () => {
  const html = page([
    record({ id: "OTRK-1", labels: ["security"] }),
    record({ id: "OTRK-2", labels: ["consent"] }),
  ]);
  expect(html.match(/pill sec/g)?.length).toBe(2);
});

test("an empty tracker shows empty states, not errors", () => {
  const html = page([], "none");
  expect(html).toContain("No task records.");
  expect(html).not.toContain(BOTH_PRESENT_READ_NOTICE);
});

test("record-derived cells are bidi-isolated (N2)", () => {
  const html = page([record({ id: "OTRK-1" })]);
  expect(html).toContain("unicode-bidi: isolate");
});

test("the Issues table has the Location and Updated columns (AC7/8)", () => {
  const html = page([
    record({ id: "OTRK-1", updatedAt: "2026-12-11T00:00:00Z" }, "completed"),
  ]);
  expect(html).toContain("<th>Updated</th>");
  expect(html).toContain("<th>Location</th>");
  expect(html).toContain("2026-12-11");
  expect(html).toContain("completed");
});

test("the page carries no decisions, planner, performance or release content (AC6)", () => {
  const html = page([record({ id: "OTRK-1" })]);
  for (const absent of [
    ">Decisions<",
    ">Planner<",
    ">Performance<",
    ">Current release<",
    ">Milestones<",
  ]) {
    expect(html).not.toContain(absent);
  }
});

test("search fields are separate data attributes, not one joined haystack (AC10)", () => {
  const html = page([
    record({ id: "OTRK-1", title: "Fix the bug", labels: ["backend"] }),
  ]);
  expect(html).toContain('data-id="otrk-1"');
  expect(html).toContain('data-title="fix the bug"');
  expect(html).toContain('data-labels="backend"');
  expect(html).not.toContain("data-search=");
});
