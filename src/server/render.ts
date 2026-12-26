import { createHash } from "node:crypto";

import { BOTH_PRESENT_READ_NOTICE } from "../domain/data-directory.ts";
import type { CurrentRelease } from "../application/current-release.ts";
import type { TrackerJson } from "../model/json.ts";

type OverviewModel = TrackerJson["overview"];
type IssueRow = TrackerJson["issues"][number];
type LoadedDecisions = TrackerJson["decisions"];
type LoadedPlanner = TrackerJson["planner"];

/** The status filter's token for a raw status. */
function statusToken(status: string): "todo" | "inprogress" | "done" | "other" {
  if (status === "To Do") return "todo";
  if (status === "In Progress" || status === "Paused") return "inprogress";
  if (status === "Done" || status === "Closed") return "done";
  return "other";
}

/** Labels shown as chips: at most three, with the security marker separate. */
function visibleLabels(row: IssueRow): readonly string[] {
  return row.labels
    .filter((label) => label !== "security" && label !== "consent")
    .slice(0, 3);
}

/** A field of a record that may be absent, or a dash. */
function text(value: unknown): string {
  return typeof value === "string" ? value : "—";
}

/** Escape every record-derived value before it reaches the page (criterion 12). */
export function escapeHtml(value: string): string {
  const replacements: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  let out = "";
  for (const character of value) {
    const replacement = replacements[character];
    if (replacement !== undefined) {
      out += replacement;
      continue;
    }
    const codePoint = character.codePointAt(0) ?? 0;
    out +=
      codePoint >= 0x20 && codePoint <= 0x7e
        ? character
        : `&#x${codePoint.toString(16).toUpperCase()};`;
  }
  return out;
}

const visibleLimit = 100;
const moreStep = 200;

function renderTiles(overview: OverviewModel): string {
  const { counts, criteria } = overview;
  const percent =
    criteria.total === 0
      ? 0
      : Math.round((criteria.done / criteria.total) * 100);
  return `<dl class="tiles">
  <div><dt>Open</dt><dd>${counts.open}</dd></div>
  <div><dt>In Progress</dt><dd>${counts.inProgress}</dd></div>
  <div><dt>To Do</dt><dd>${counts.toDo}</dd></div>
  <div><dt>Done</dt><dd>${counts.done}</dd></div>
  <div><dt>Other</dt><dd>${counts.other}</dd></div>
  <div><dt>Total</dt><dd>${counts.total}</dd></div>
</dl>
<div class="progress" role="img" aria-label="${criteria.done} of ${criteria.total} acceptance criteria met">
  <div class="bar"><span style="width:${percent}%"></span></div>
  <p>${criteria.done} / ${criteria.total} acceptance criteria met</p>
</div>`;
}

function renderRecent(overview: OverviewModel): string {
  if (overview.recent.length === 0) {
    return `<p class="empty">No task records.</p>`;
  }
  const rows = overview.recent
    .map(
      (record) => `<tr>
  <td>${escapeHtml(record.updatedAt?.slice(0, 10) ?? "—")}</td>
  <td><code>${escapeHtml(record.id)}</code></td>
  <td>${escapeHtml(record.title)}</td>
  <td>${escapeHtml(record.status)}</td>
</tr>`,
    )
    .join("\n");
  return `<table class="recent">
  <thead><tr><th>Updated</th><th>ID</th><th>Title</th><th>Status</th></tr></thead>
  <tbody>
${rows}
  </tbody>
</table>`;
}

function renderLabels(overview: OverviewModel): string {
  if (overview.labels.length === 0) {
    return `<p class="empty">No labels.</p>`;
  }
  const items = overview.labels
    .map(
      (entry) =>
        `<li><span class="chip">${escapeHtml(entry.label)}</span><span class="count">${entry.count}</span></li>`,
    )
    .join("\n");
  return `<ul class="labels">\n${items}\n</ul>`;
}

/**
 * OTRK-5 / ruling 3: the newest git tag is the current release; a differing
 * package.json version is the candidate; no tag is a valid empty state.
 * Milestones are deliberately absent -- they belong to the Planner.
 */
function renderRelease(release: CurrentRelease): string {
  const version = release.packageVersionUnreadable
    ? "unreadable"
    : release.packageVersion;
  if (release.tag === null) {
    // N5: the package version is page text; isolate it like every other value.
    const packageVersion =
      version === null
        ? ""
        : `<p class="muted">package.json version: <code>${escapeHtml(version)}</code></p>`;
    return `<p class="empty">No release recorded.</p>${packageVersion}`;
  }
  const rows: string[] = [
    `<div><dt>Tag</dt><dd><code>${escapeHtml(release.tag)}</code></dd></div>`,
    `<div><dt>Commit</dt><dd><code>${escapeHtml(release.commit ?? "—")}</code></dd></div>`,
    `<div><dt>Tagged</dt><dd>${escapeHtml(release.taggedAt ?? "—")}</dd></div>`,
    `<div><dt>package.json</dt><dd>${
      version === null ? "—" : `<code>${escapeHtml(version)}</code>`
    }</dd></div>`,
  ];
  if (release.candidate !== null) {
    rows.push(
      `<div><dt>Candidate</dt><dd><code>${escapeHtml(release.candidate)}</code></dd></div>`,
    );
  }
  return `<dl class="release">\n  ${rows.join("\n  ")}\n</dl>`;
}

/**
 * OTRK-4 / ruling 2: decisions, open questions and to-dos, each family shown
 * separately and read-only. Every value is escaped like any other.
 */
function renderDecisions(decisions: LoadedDecisions): string {
  const decisionRows =
    decisions.decisions.length === 0
      ? `<p class="empty">No decisions recorded.</p>`
      : `<table class="decisions">
  <thead><tr><th>ID</th><th>Title</th><th>Status</th><th>Decided by</th><th>At</th></tr></thead>
  <tbody>
${decisions.decisions
  .map(
    (decision) => `<tr>
  <td><code>${escapeHtml(decision.id)}</code></td>
  <td>${escapeHtml(decision.title)}</td>
  <td>${escapeHtml(decision.status)}</td>
  <td>${escapeHtml(text(decision.decidedBy))}</td>
  <td>${escapeHtml(text(decision.at))}</td>
</tr>`,
  )
  .join("\n")}
  </tbody>
</table>`;

  const questionRows =
    decisions.openQuestions.length === 0
      ? `<p class="empty">No open questions.</p>`
      : `<table class="questions">
  <thead><tr><th>ID</th><th>Title</th><th>Status</th><th>Created</th></tr></thead>
  <tbody>
${decisions.openQuestions
  .map(
    (question) => `<tr>
  <td><code>${escapeHtml(question.id)}</code></td>
  <td>${escapeHtml(question.title)}</td>
  <td>${escapeHtml(question.status)}</td>
  <td>${escapeHtml(text(question.createdAt))}</td>
</tr>`,
  )
  .join("\n")}
  </tbody>
</table>`;

  const toDoRows =
    decisions.toDos.length === 0
      ? `<p class="empty">No to-dos.</p>`
      : `<table class="todos">
  <thead><tr><th>ID</th><th>Title</th><th>Status</th><th>Priority</th><th>Type</th></tr></thead>
  <tbody>
${decisions.toDos
  .map(
    (toDo) => `<tr>
  <td><code>${escapeHtml(toDo.id)}</code></td>
  <td>${escapeHtml(toDo.title)}</td>
  <td>${escapeHtml(toDo.status)}</td>
  <td>${escapeHtml(toDo.priority ?? "—")}</td>
  <td>${escapeHtml(toDo.type ?? "—")}</td>
</tr>`,
  )
  .join("\n")}
  </tbody>
</table>`;

  return `<h2>Decisions</h2>
    ${decisionRows}
    <h2>Open questions</h2>
    ${questionRows}
    <h2>To-dos</h2>
    ${toDoRows}`;
}

/**
 * OTRK-8 / Planner ruling A: planning.json .milestones[], read by presence,
 * with each taskId resolved to its own current status. A task id that resolves
 * to no record is named on the page and does not fail it.
 */
function renderPlanner(planner: LoadedPlanner): string {
  if (planner.milestones.length === 0) {
    return `<p class="empty">No milestones recorded.</p>`;
  }
  return planner.milestones
    .map((milestone) => {
      // Every record-derived value gets its own <bdi>: a U+202E in one field
      // cannot reverse a neighbouring field (B1).
      const description =
        milestone.description === null
          ? ""
          : `<p class="milestone-description"><bdi>${escapeHtml(milestone.description)}</bdi></p>`;
      const tasks =
        milestone.tasks.length === 0
          ? `<p class="empty">No linked tasks.</p>`
          : `<ul class="milestone-tasks">
${milestone.tasks
  .map((task) =>
    task.missing
      ? `<li class="missing">missing task <bdi>${escapeHtml(task.id)}</bdi></li>`
      : `<li><code>${escapeHtml(task.id)}</code>
    <bdi>${escapeHtml(task.status ?? "—")}</bdi>${task.title === null ? "" : ` · <bdi>${escapeHtml(task.title)}</bdi>`}</li>`,
  )
  .join("\n")}
</ul>`;
      return `<article class="milestone">
  <h3><code>${escapeHtml(milestone.id)}</code> <bdi>${escapeHtml(milestone.title)}</bdi></h3>
  <p><span class="pill status"><bdi>${escapeHtml(milestone.status)}</bdi></span></p>
  ${description}
  ${tasks}
</article>`;
    })
    .join("\n");
}

function renderIssueRow(row: IssueRow, index: number): string {
  const chips = visibleLabels(row)
    .map((label) => `<span class="chip">${escapeHtml(label)}</span>`)
    .join(" ");
  const security = row.security ? `<span class="pill sec">security</span>` : "";
  const labels = [chips, security].filter((part) => part !== "").join(" ");
  // OTRK-7 item 4: labels are a JSON array so the client can test each label
  // separately; a space-joined haystack matches across label boundaries.
  const searchLabels = JSON.stringify(
    row.labels.map((label) => label.toLowerCase()),
  );
  return `<tr data-id="${escapeHtml(row.id.toLowerCase())}" data-title="${escapeHtml(
    row.title.toLowerCase(),
  )}" data-labels="${escapeHtml(searchLabels)}" data-status="${statusToken(
    row.status,
  )}" data-terminal="${row.terminal}" data-security="${row.security}" data-index="${index}"${
    index >= visibleLimit ? " hidden" : ""
  }>
  <td><code>${escapeHtml(row.id)}</code></td>
  <td>${escapeHtml(row.title)}</td>
  <td>${escapeHtml(row.status)}</td>
  <td>${labels}</td>
  <td class="num">${row.criteria.done}/${row.criteria.total}</td>
  <td>${escapeHtml(row.updatedDate ?? "—")}</td>
  <td>${escapeHtml(row.location)}</td>
</tr>`;
}

function renderIssues(issues: readonly IssueRow[]): string {
  if (issues.length === 0) {
    return `<p class="empty">No task records.</p>`;
  }
  const rows = issues.map(renderIssueRow).join("\n");
  const initialShown = Math.min(issues.length, visibleLimit);
  return `<div class="controls">
  <input id="q" type="search" placeholder="Search id, title or label" aria-label="Search">
  <select id="status" aria-label="Status filter">
    <option value="open" selected>Open</option>
    <option value="To Do">To Do</option>
    <option value="In Progress">In Progress</option>
    <option value="Done">Done</option>
    <option value="all">All</option>
  </select>
  <label class="check"><input id="sec" type="checkbox"> Security only</label>
  <span id="count" class="count" aria-live="polite">${initialShown} of ${issues.length}</span>
</div>
<table id="issues-table">
  <thead><tr><th>ID</th><th>Title</th><th>Status</th><th>Labels</th><th>Criteria</th><th>Updated</th><th>Location</th></tr></thead>
  <tbody>
${rows}
  </tbody>
</table>
<div class="more"><button id="more" type="button" hidden>Show ${moreStep} more</button></div>`;
}

// The client script is plain single-quoted JS: no template literals, so it can
// sit inside this module's own template string without interpolation.
export const clientScript = `
(function () {
  var views = {
    overview: document.getElementById('view-overview'),
    issues: document.getElementById('view-issues'),
    release: document.getElementById('view-release'),
    decisions: document.getElementById('view-decisions'),
    planner: document.getElementById('view-planner')
  };
  var navButtons = Array.prototype.slice.call(document.querySelectorAll('[data-view]'));
  function show(name) {
    Object.keys(views).forEach(function (key) {
      views[key].hidden = key !== name;
    });
    navButtons.forEach(function (button) {
      button.setAttribute('aria-selected', String(button.dataset.view === name));
    });
  }
  navButtons.forEach(function (button) {
    button.addEventListener('click', function () { show(button.dataset.view); });
  });
  show('overview');

  var rows = Array.prototype.slice.call(document.querySelectorAll('#issues-table tbody tr[data-id]'));
  if (rows.length === 0) return;
  var q = document.getElementById('q');
  var status = document.getElementById('status');
  var sec = document.getElementById('sec');
  var more = document.getElementById('more');
  var count = document.getElementById('count');
  var PAGE = ${visibleLimit};
  var STEP = ${moreStep};
  var limit = PAGE;

  function statusOk(row, value) {
    if (value === 'all') return true;
    if (value === 'open') return row.dataset.terminal !== 'true';
    if (value === 'To Do') return row.dataset.status === 'todo';
    if (value === 'In Progress') return row.dataset.status === 'inprogress';
    if (value === 'Done') return row.dataset.status === 'done';
    return true;
  }

  function labelsOf(row) {
    try { return JSON.parse(row.dataset.labels || '[]'); } catch (e) { return []; }
  }

  function labelMatches(labels, term) {
    for (var i = 0; i < labels.length; i += 1) {
      if (String(labels[i]).toLowerCase().indexOf(term) !== -1) return true;
    }
    return false;
  }

  function apply() {
    var term = (q.value || '').trim().toLowerCase();
    var matched = 0;
    var shown = 0;
    rows.forEach(function (row) {
      var matches = !term ||
        row.dataset.id.indexOf(term) !== -1 ||
        row.dataset.title.indexOf(term) !== -1 ||
        labelMatches(labelsOf(row), term);
      var ok = matches &&
        statusOk(row, status.value) &&
        (!sec.checked || row.dataset.security === 'true');
      if (!ok) { row.hidden = true; return; }
      matched += 1;
      if (shown < limit) { row.hidden = false; shown += 1; }
      else { row.hidden = true; }
    });
    more.hidden = matched <= limit;
    count.textContent = matched === 0 ? 'No matches' : shown + ' of ' + matched;
  }

  q.addEventListener('input', apply);
  status.addEventListener('change', apply);
  sec.addEventListener('change', apply);
  more.addEventListener('click', function () { limit += STEP; apply(); });
  apply();
})();
`;

/** The exact base64 SHA-256 of the inline script, for the CSP `script-src`. */
export function inlineScriptHash(): string {
  return createHash("sha256").update(clientScript, "utf8").digest("base64");
}

export interface PageInput {
  readonly overview: OverviewModel;
  readonly issues: readonly IssueRow[];
  readonly release: CurrentRelease;
  readonly decisions: LoadedDecisions;
  readonly planner: LoadedPlanner;
}

/** One self-contained read-only page with the Overview, Issues, Current
 * release, Decisions and Planner tabs. */
export function renderPage(input: PageInput): string {
  const { overview, issues, release, decisions, planner } = input;
  const repository = escapeHtml(overview.repository);
  const banner = overview.conflict
    ? `<div class="banner" role="status">${escapeHtml(BOTH_PRESENT_READ_NOTICE)}</div>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Opum Tracker — ${repository}</title>
<style>
:root { color-scheme: light dark; --line: #d9d9d9; --muted: #6b6b6b; --accent: #2f6f4f; }
* { box-sizing: border-box; }
body { margin: 0; font: 15px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; }
header { padding: 20px 24px 0; border-bottom: 1px solid var(--line); }
.brand { font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
header h1 { margin: 4px 0 2px; font-size: 24px; }
.muted { color: var(--muted); margin: 0 0 12px; }
nav { display: flex; gap: 4px; }
nav button { border: 0; background: none; padding: 10px 14px; font: inherit; cursor: pointer; border-bottom: 2px solid transparent; }
nav button[aria-selected="true"] { border-bottom-color: var(--accent); font-weight: 600; }
main { padding: 20px 24px 48px; max-width: 1200px; }
h2 { font-size: 16px; margin: 24px 0 8px; }
.banner { border: 1px solid #c9a227; background: #fff8dc; color: #4a3a00; padding: 10px 12px; border-radius: 6px; margin-bottom: 16px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 10px; margin: 0 0 16px; }
.tiles div { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
.tiles dt { font-size: 12px; color: var(--muted); }
.tiles dd { margin: 2px 0 0; font-size: 22px; font-weight: 600; }
.release { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; margin: 0 0 16px; }
.release div { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
.release dt { font-size: 12px; color: var(--muted); }
.release dd { margin: 2px 0 0; font-weight: 600; }
.progress .bar { height: 8px; background: var(--line); border-radius: 999px; overflow: hidden; }
.progress .bar span { display: block; height: 100%; background: var(--accent); }
.progress p { margin: 6px 0 0; color: var(--muted); font-size: 13px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
td.num { font-variant-numeric: tabular-nums; }
td, dd, h1 { unicode-bidi: isolate; }
code { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; unicode-bidi: isolate; }
.chip { display: inline-block; border: 1px solid var(--line); border-radius: 999px; padding: 0 8px; font-size: 12px; margin-right: 4px; }
.pill { display: inline-block; border-radius: 999px; padding: 0 8px; font-size: 12px; font-weight: 600; }
.pill.sec { background: #fbe3d6; color: #7a2e00; }
.count { color: var(--muted); font-size: 13px; margin-left: 6px; }
.controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; }
.controls input[type="search"] { flex: 1 1 240px; padding: 6px 8px; font: inherit; }
.controls select { padding: 6px 8px; font: inherit; }
.check { font-size: 14px; }
.labels { list-style: none; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.labels li { display: flex; align-items: center; }
.milestone { border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; }
.milestone h3 { margin: 0 0 6px; font-size: 15px; }
.milestone-description { margin: 6px 0; }
.pill.status { background: #e8f0ea; color: #224d36; }
.milestone-tasks { margin: 8px 0 0; padding-left: 20px; }
.milestone-tasks li { margin: 2px 0; unicode-bidi: isolate; }
.milestone-tasks .missing { color: #7a2e00; }
.empty { color: var(--muted); }
.more { margin-top: 12px; }
button#more { padding: 6px 10px; font: inherit; cursor: pointer; }
</style>
</head>
<body>
<header>
  <div class="brand">Opum Tracker</div>
  <h1>${repository}</h1>
  <p class="muted">${escapeHtml(overview.dataDirectory)} · ${escapeHtml(overview.kind)}</p>
  <nav>
    <button type="button" data-view="overview" aria-selected="true">Overview</button>
    <button type="button" data-view="issues" aria-selected="false">Issues</button>
    <button type="button" data-view="release" aria-selected="false">Current release</button>
    <button type="button" data-view="decisions" aria-selected="false">Decisions</button>
    <button type="button" data-view="planner" aria-selected="false">Planner</button>
  </nav>
</header>
<main>
  <section id="view-overview" class="view">
    ${banner}
    <h2>Tasks</h2>
    ${renderTiles(overview)}
    <h2>Recent activity</h2>
    ${renderRecent(overview)}
    <h2>Labels</h2>
    ${renderLabels(overview)}
  </section>
  <section id="view-issues" class="view" hidden>
    <h2>Issues</h2>
    ${renderIssues(issues)}
  </section>
  <section id="view-release" class="view" hidden>
    <h2>Current release</h2>
    ${renderRelease(release)}
  </section>
  <section id="view-decisions" class="view" hidden>
    ${renderDecisions(decisions)}
  </section>
  <section id="view-planner" class="view" hidden>
    <h2>Planner</h2>
    ${renderPlanner(planner)}
  </section>
</main>
<script>${clientScript}</script>
</body>
</html>
`;
}
