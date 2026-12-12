import { expect, test } from "bun:test";

import { buildIssueRows } from "../src/application/issues.ts";
import type { LoadedRecord } from "../src/application/load-tracker.ts";
import type { LoadedDecisions } from "../src/application/decisions.ts";
import type { LoadedPlanner } from "../src/application/planner.ts";
import type { CurrentRelease } from "../src/application/current-release.ts";
import { buildOverview } from "../src/application/overview.ts";
import { BOTH_PRESENT_READ_NOTICE } from "../src/domain/data-directory.ts";
import { escapeHtml, renderPage } from "../src/server/render.ts";
import { noDecisions } from "./helpers/decisions.ts";
import { noPlanner } from "./helpers/planner.ts";
import { record } from "./helpers/records.ts";

const noRelease: CurrentRelease = {
  tag: null,
  tagVersion: null,
  commit: null,
  taggedAt: null,
  packageVersion: null,
  candidate: null,
  packageVersionUnreadable: false,
};

function page(
  records: readonly LoadedRecord[],
  kind: "new" | "legacy" | "both" | "none" = "legacy",
  release: CurrentRelease = noRelease,
  decisions: LoadedDecisions = noDecisions,
  planner: LoadedPlanner = noPlanner,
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
    release,
    decisions,
    planner,
  });
}

test("the page has the Overview, Issues, Current release, Decisions and Planner tabs, the repository and the data directory", () => {
  const html = page([record({ id: "OTRK-1", title: "First task" })]);
  expect(html).toContain(">Overview<");
  expect(html).toContain(">Issues<");
  expect(html).toContain(">Current release<");
  expect(html).toContain(">Decisions<");
  expect(html).toContain(">Planner<");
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

test("the Decisions tab shows decisions, open questions and to-dos separately (AC4)", () => {
  const html = page([], "legacy", noRelease, {
    decisions: [
      {
        id: "DEC-2",
        title: "Adopt A",
        outcome: "A is adopted.",
        status: "accepted",
        decidedBy: "operator",
        at: "2026-12-01T00:00:00Z",
      },
    ],
    openQuestions: [
      {
        id: "Q-1",
        title: "Which one?",
        options: [],
        status: "open",
        createdAt: "2026-12-02T00:00:00Z",
      },
    ],
    toDos: [
      {
        id: "OTRK-9",
        title: "Do the thing",
        status: "Paused",
        priority: "high",
        type: "feature",
      },
    ],
  });
  expect(html).toContain("<h2>Decisions</h2>");
  expect(html).toContain("<h2>Open questions</h2>");
  expect(html).toContain("<h2>To-dos</h2>");
  expect(html).toContain("DEC-2");
  expect(html).toContain("accepted");
  expect(html).toContain("operator");
  expect(html).toContain("2026-12-01");
  expect(html).toContain("Q-1");
  expect(html).toContain("2026-12-02");
  expect(html).toContain("OTRK-9");
  expect(html).toContain("Paused");
  expect(html).toContain("high");
  expect(html).toContain("feature");
});

test("an absent family shows its own empty state, not an error (AC6)", () => {
  const html = page([]);
  expect(html).toContain("No decisions recorded.");
  expect(html).toContain("No open questions.");
  expect(html).toContain("No to-dos.");
});

test("decision, question and to-do values are escaped", () => {
  const html = page([], "legacy", noRelease, {
    decisions: [
      {
        id: "DEC-1",
        title: "<script>alert(1)</script>",
        outcome: "x",
        status: "accepted",
      },
    ],
    openQuestions: [
      { id: "Q-1", title: "<b>q</b>", options: [], status: "open" },
    ],
    toDos: [
      {
        id: "OTRK-1",
        title: "& <i>t</i>",
        status: "To Do",
        priority: null,
        type: null,
      },
    ],
  });
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("&lt;b&gt;q&lt;/b&gt;");
  expect(html).toContain("&amp; &lt;i&gt;t&lt;/i&gt;");
  expect(html).not.toContain("<script>alert(1)</script>");
});

test("the Planner tab shows a milestone and its linked tasks in file order (AC2/AC3)", () => {
  const html = page([], "legacy", noRelease, noDecisions, {
    milestones: [
      {
        id: "M-1",
        title: "First milestone",
        status: "open",
        description: "Ship the first slice.",
        tasks: [
          { id: "OTRK-2", title: "Second", status: "Done", missing: false },
          { id: "OTRK-1", title: "First", status: "To Do", missing: false },
        ],
      },
    ],
  });
  expect(html).toContain("<h2>Planner</h2>");
  expect(html).toContain("M-1");
  expect(html).toContain("First milestone");
  expect(html).toContain('<span class="pill status"><bdi>open</bdi></span>');
  expect(html).toContain("Ship the first slice.");
  const second = html.indexOf("OTRK-2");
  const first = html.indexOf("OTRK-1");
  expect(second).toBeGreaterThan(-1);
  expect(first).toBeGreaterThan(second);
});

test("a taskId that resolves to no record is named and does not fail the page (AC4)", () => {
  const html = page([], "legacy", noRelease, noDecisions, {
    milestones: [
      {
        id: "M-1",
        title: "One",
        status: "open",
        description: null,
        tasks: [{ id: "OTRK-99", title: null, status: null, missing: true }],
      },
    ],
  });
  expect(html).toContain("missing task <bdi>OTRK-99</bdi>");
});

test("an empty milestone list renders the first-class empty state (AC5)", () => {
  const html = page([]);
  expect(html).toContain("No milestones recorded.");
});

test("milestone values are escaped", () => {
  const html = page([], "legacy", noRelease, noDecisions, {
    milestones: [
      {
        id: "M-1",
        title: "<script>alert(1)</script>",
        status: "open",
        description: "<b>desc</b>",
        tasks: [
          {
            id: "OTRK-1",
            title: "& <i>t</i>",
            status: "To Do",
            missing: false,
          },
        ],
      },
    ],
  });
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("&lt;b&gt;desc&lt;/b&gt;");
  expect(html).toContain("&amp; &lt;i&gt;t&lt;/i&gt;");
  expect(html).not.toContain("<script>alert(1)</script>");
});

test("every milestone field isolates hostile bidi and C1 controls (B1)", () => {
  // RLO, C1 CSI, and an unbalanced LRI/RLI/FSI run (three openers, no PDI).
  const hostile = "‮\u009B⁦⁧⁨";
  const escaped = "&#x202E;&#x9B;&#x2066;&#x2067;&#x2068;";
  const html = page([], "legacy", noRelease, noDecisions, {
    milestones: [
      {
        id: `M-1${hostile}`,
        title: `title${hostile}`,
        status: `open${hostile}`,
        description: `desc${hostile}`,
        tasks: [
          {
            id: `OTRK-1${hostile}`,
            title: `t-title${hostile}`,
            status: `t-status${hostile}`,
            missing: false,
          },
          {
            id: `OTRK-99${hostile}`,
            title: null,
            status: null,
            missing: true,
          },
        ],
      },
    ],
  });
  expect(html).not.toContain("‮");
  expect(html).not.toContain("\u009B");
  expect(html).not.toContain("⁦");
  expect(html).not.toContain("⁧");
  expect(html).not.toContain("⁨");
  // Each value is its own isolated element: the id in <code> (isolated by
  // CSS), every other field in <bdi>, with the linked task's status and title
  // separate so a bidi control in one cannot reverse the other; a missing
  // task's id is isolated in <bdi> too.
  expect(html).toContain(`<code>M-1${escaped}</code>`);
  expect(html).toContain(`<bdi>title${escaped}</bdi>`);
  expect(html).toContain(
    `<span class="pill status"><bdi>open${escaped}</bdi></span>`,
  );
  expect(html).toContain(`<bdi>desc${escaped}</bdi>`);
  expect(html).toContain(`<code>OTRK-1${escaped}</code>`);
  expect(html).toContain(`<bdi>t-status${escaped}</bdi>`);
  expect(html).toContain(`<bdi>t-title${escaped}</bdi>`);
  expect(html).toContain(`missing task <bdi>OTRK-99${escaped}</bdi>`);
});

test("the page carries no Milestones or Performance tab yet", () => {
  const html = page([record({ id: "OTRK-1" })]);
  expect(html).not.toContain(">Milestones<");
  expect(html).not.toContain(">Performance<");
});

test("the Current release tab shows the tag, commit and tag date (AC1/AC2)", () => {
  const html = page([], "legacy", {
    tag: "v0.1.0",
    tagVersion: "0.1.0",
    commit: "abc1234",
    taggedAt: "2026-12-01T00:00:00+00:00",
    packageVersion: "0.1.0",
    candidate: null,
    packageVersionUnreadable: false,
  });
  expect(html).toContain("<dt>Tag</dt>");
  expect(html).toContain("v0.1.0");
  expect(html).toContain("abc1234");
  expect(html).toContain("2026-12-01");
  expect(html).not.toContain("No release recorded.");
  expect(html).not.toContain("<dt>Candidate</dt>");
});

test("a differing package version is shown as the candidate (AC3)", () => {
  const html = page([], "legacy", {
    tag: "v0.1.0",
    tagVersion: "0.1.0",
    commit: "abc1234",
    taggedAt: "2026-12-01T00:00:00+00:00",
    packageVersion: "0.2.0",
    candidate: "0.2.0",
    packageVersionUnreadable: false,
  });
  expect(html).toContain("<dt>Candidate</dt>");
  expect(html).toContain("0.2.0");
});

test("no tag is a valid empty state saying no release recorded (AC4)", () => {
  const html = page([], "legacy", {
    ...noRelease,
    packageVersion: "0.1.0",
  });
  expect(html.toLowerCase()).toContain("no release recorded");
  expect(html).not.toContain("<dt>Tag</dt>");
});

test("an unreadable package.json renders as unreadable (N6)", () => {
  const html = page([], "legacy", {
    ...noRelease,
    packageVersionUnreadable: true,
  });
  expect(html).toContain("package.json version: <code>unreadable</code>");
});

test("release values are escaped like every other value (AC5)", () => {
  const html = page([], "legacy", {
    tag: `<script>alert(1)</script>`,
    tagVersion: `<script>alert(1)</script>`,
    commit: `abc‮123`,
    taggedAt: `2026-12-01\u009b`,
    packageVersion: `1.0.0"&`,
    candidate: `1.0.0"&`,
    packageVersionUnreadable: false,
  });
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("&#x202E;");
  expect(html).toContain("&#x9B;");
  expect(html).toContain("1.0.0&quot;&amp;");
  expect(html).not.toContain("<script>alert(1)</script>");
});

test("search fields are separate data attributes, with labels as a JSON list (AC10, OTRK-7 item 4)", () => {
  const html = page([
    record({ id: "OTRK-1", title: "Fix the bug", labels: ["backend"] }),
  ]);
  expect(html).toContain('data-id="otrk-1"');
  expect(html).toContain('data-title="fix the bug"');
  expect(html).toContain('data-labels="[&quot;backend&quot;]"');
  expect(html).not.toContain("data-search=");
});
