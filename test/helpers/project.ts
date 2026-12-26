// OTRK-18 test helper: the example-project generator. It builds a real Git
// repository with invented but believable records — tasks in every state,
// questions, decisions, milestones and ideas — that the published tools read
// (Opum Tasks 1.0.0 and 1.0.1 for the .opum/tasks/ layout, quest 0.15.1 for
// the .quest/ layout). The record files are written directly, for speed: 2,000
// tasks are bytes on disk in about a second, no tool command is run to make
// them. The same seed gives the same bytes, so a test can compare two runs.
//
// No real project names or records appear anywhere: every name is invented
// here, from the project name down to the task titles, and a test refuses a
// title that is just "Task <n>". A person will look at this project, so the
// titles read like work a small team really does.
//
// The generator runs git itself (init, add, commit with fixed author and
// dates) with a hermetic environment; the repository is real, with a commit,
// so the tools accept it and later tests can switch branches on it.
//
// The disk has only a few GB free on the machines these tests run on: every
// test deletes its projects through {@link cleanupProjects}, also when it
// fails, and only one project with 2,000 tasks may exist at a time. Test files
// run in parallel, so a file that makes such projects holds
// {@link lockLargeProjects} from its first test to its last, and in between
// creates the next one only after the last is gone.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type ProjectLayout = "new" | "legacy";

export interface CreateProjectOptions {
  /** Total task records: active + completed + archived. 40 or 2,000. */
  readonly tasks: 40 | 2000;
  readonly layout: ProjectLayout;
  /** Two tasks that wait for each other; `task list --ready` then fails. */
  readonly loop?: boolean;
  /** The same seed gives the same bytes, on every system. */
  readonly seed: number;
}

/** A generated project: the real Git repository and what was written into it. */
export interface Project {
  /** The project root; its `.git` lives here and the tools run in it. */
  readonly root: string;
  readonly layout: ProjectLayout;
  /** `.opum/tasks` or `.quest`, relative to the root. */
  readonly dataDirectory: string;
  readonly taskCount: number;
  /** Tasks the tools list as ready: To Do with only finished dependencies. */
  readonly readyCount: number;
  readonly questionCount: number;
  readonly decisionCount: number;
  readonly milestoneCount: number;
  readonly draftCount: number;
  /** An empty home folder for the tools and for git. */
  readonly home: string;
}

// ---------------------------------------------------------------- the words

/** Invented people, for assignees and actors. */
const PEOPLE = ["Maya", "Eli", "Noa", "Iris", "Ravi", "June"] as const;

const VERBS = [
  "Build",
  "Fix",
  "Polish",
  "Split",
  "Move",
  "Shorten",
  "Guard",
  "Explain",
  "Sketch",
  "Measure",
  "Rework",
  "Thread",
  "Wire",
  "Unwind",
  "Trim",
  "Anchor",
  "Level",
  "Shield",
  "Plumb",
  "Weather",
  "Settle",
  "Loosen",
  "Trace",
  "Batch",
  "Rehearse",
] as const;

const OBJECTS = [
  "welcome screen",
  "search box",
  "export menu",
  "night theme",
  "sign-in flow",
  "label picker",
  "archive list",
  "merge button",
  "comment box",
  "milestone map",
  "error banner",
  "keyboard map",
  "empty state",
  "loading ring",
  "date picker",
  "draft shelf",
  "filter row",
  "side panel",
  "status chip",
  "help drawer",
  "undo stack",
  "report page",
  "review queue",
  "badge row",
  "board header",
] as const;

const QUALIFIERS = [
  "",
  "for small screens",
  "on slow disks",
  "with the new design",
  "before the next release",
  "for new members",
  "without a restart",
  "in dark mode",
  "while offline",
] as const;

const QUESTION_TITLES = [
  "Which colour leads the banner?",
  "Who reviews the docs?",
  "When do we cut the next release?",
  "Where do error reports land?",
  "How long do we keep drafts?",
  "Which fonts ship in the package?",
  "What counts as a fast first page?",
  "Should the export include archived tasks?",
  "Which board columns does the team use?",
  "When is a task ready to start?",
] as const;

const DECISION_TITLES = [
  "Use a light theme first",
  "Ship the docs in the package",
  "Read the records through the commands",
  "Keep the archive local",
  "Bundle the fonts",
  "Show ideas below the backlog",
  "One page per repository",
  "Name every view after its data",
] as const;

const MILESTONE_TITLES = [
  "First look",
  "Live updates",
  "The packed package",
  "Search everywhere",
  "A day without restarts",
  "Say what changed",
] as const;

const DRAFT_TITLES = [
  "A later idea",
  "Fold the graph in",
  "Remember the last view",
  "Name the loop",
  "Speak the status",
  "Keep the history warm",
  "Colour the milestones",
  "Listen for the bell",
  "Walk the board",
  "Count the quiet minutes",
] as const;

const LABELS = ["ui", "docs", "core", "perf", "tests", "paperwork"] as const;

const TYPES = ["feature", "bug", "chore", "docs", "enhancement"] as const;
const PRIORITIES = ["low", "medium", "high", "critical"] as const;

// ------------------------------------------------------------------- the rng

/** A small seeded PRNG (mulberry32): the same seed gives the same sequence on
 * every system, with no dependency on platform randomness. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(list: readonly T[], roll: number): T {
  return (list[Math.floor(roll * list.length) % list.length] ?? list[0]) as T;
}

// ------------------------------------------------------------ the records

type Role =
  | "finished"
  | "ready"
  | "in-progress"
  | "waiting"
  | "paused"
  | "archived";

const ROLE_WEIGHTS: readonly (readonly [Role, number])[] = [
  ["finished", 0.2],
  ["ready", 0.42],
  ["in-progress", 0.15],
  ["waiting", 0.1],
  ["paused", 0.05],
  ["archived", 0.08],
];

function weightedRole(roll: number): Role {
  let rest = roll;
  for (const [role, weight] of ROLE_WEIGHTS) {
    rest -= weight;
    if (rest < 0) return role;
  }
  return "ready";
}

const BASE_TIME = Date.UTC(2026, 11, 1); // 2026-12-01T00:00:00.000Z

/** One believable title, unique across the project, from the seeded stream. */
function makeTitles(count: number, random: () => number): readonly string[] {
  const used = new Set<string>();
  const titles: string[] = [];
  while (titles.length < count) {
    const verb = pick(VERBS, random());
    const object = pick(OBJECTS, random());
    const qualifier = pick(QUALIFIERS, random());
    const title =
      qualifier === ""
        ? `${verb} the ${object}`
        : `${verb} the ${object} ${qualifier}`;
    if (!used.has(title)) {
      used.add(title);
      titles.push(title);
    }
  }
  return titles;
}

/** The plan for every task id: which state it gets, in id order. The first
 * eight ids are a fixed believable skeleton, the loop pair takes the last two,
 * and the rest fall where the seeded stream puts them. */
function assignRoles(
  count: number,
  loop: boolean,
  random: () => number,
): readonly Role[] {
  const roles: Role[] = new Array<Role>(count);
  const loopStart = loop ? count - 2 : count;
  const skeleton: readonly Role[] = [
    "finished",
    "ready",
    "in-progress",
    "waiting",
    "paused",
    "archived",
    "ready",
    "finished",
  ];
  for (let index = 0; index < count; index += 1) {
    if (index < skeleton.length && skeleton[index] !== undefined)
      roles[index] = skeleton[index] as Role;
    else if (loop && index >= loopStart) roles[index] = "ready";
    else roles[index] = weightedRole(random());
  }
  return roles;
}

interface RecordPlan {
  readonly titles: readonly string[];
  readonly roles: readonly Role[];
  /** ids of finished tasks, in id order. */
  readonly finished: readonly string[];
  /** ids of active (non-archived) tasks, in id order. */
  readonly active: readonly string[];
  readonly activeIds: ReadonlySet<string>;
  readonly finishedIds: ReadonlySet<string>;
}

function plan(count: number, loop: boolean, random: () => number): RecordPlan {
  const titles = makeTitles(count, random);
  const roles = assignRoles(count, loop, random);
  const finished: string[] = [];
  const active: string[] = [];
  const activeIds = new Set<string>();
  const finishedIds = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    const id = `DEM-${index + 1}`;
    const role = roles[index];
    if (role === "finished") {
      finished.push(id);
      finishedIds.add(id);
    } else if (role === "archived") {
      // Archived tasks are not active work; they never block anyone.
    } else {
      active.push(id);
      activeIds.add(id);
    }
  }
  return { titles, roles, finished, active, activeIds, finishedIds };
}

/** ISO timestamp for record number `index`: fixed base plus a fixed step, so
 * the same seed gives the same bytes on every run. */
function stamp(index: number, offsetMs: number): string {
  return new Date(BASE_TIME + index * 57_000 + offsetMs).toISOString();
}

function taskRecord(
  id: string,
  title: string,
  role: Role,
  index: number,
  random: () => number,
  plan: RecordPlan,
): string {
  // A dependency always points at an earlier id, so the only cycle possible
  // is the loop the seed asked for.
  const earlierFinished = plan.finished.filter(
    (finished) =>
      Number(finished.slice("DEM-".length)) < Number(id.slice("DEM-".length)),
  );
  const earlierActive = plan.active.filter(
    (active) =>
      Number(active.slice("DEM-".length)) < Number(id.slice("DEM-".length)),
  );
  let dependencies: readonly string[] = [];
  if (role === "waiting" && earlierActive.length > 0) {
    dependencies = [pick(earlierActive, random())];
  } else if (role === "ready" && earlierFinished.length > 0 && random() < 0.4) {
    dependencies = [pick(earlierFinished, random())];
  } else if (
    role === "finished" &&
    earlierFinished.length > 0 &&
    random() < 0.3
  ) {
    dependencies = [pick(earlierFinished, random())];
  }
  const status =
    role === "finished"
      ? "Done"
      : role === "in-progress"
        ? "In Progress"
        : role === "paused"
          ? "Paused"
          : "To Do";
  const acceptanceCriteria =
    role === "finished"
      ? [
          {
            index: 0,
            text: title,
            checked: true,
          },
        ]
      : [];
  const record: Record<string, unknown> = {
    id,
    aliases: [],
    title,
    status,
  };
  if (role === "finished" || role === "in-progress") {
    record.priority = pick(PRIORITIES, random());
    record.type = pick(TYPES, random());
  }
  record.acceptanceCriteria = acceptanceCriteria;
  record.definitionOfDone = [];
  record.plan = [];
  record.implementationNotes = [];
  record.comments =
    role === "finished" && random() < 0.3
      ? [
          {
            id: `C-${id.slice("DEM-".length)}`,
            authorId: pick(PEOPLE, random()),
            body: pick(COMMENT_BODIES, random()),
            createdAt: stamp(index, 86_000),
          },
        ]
      : [];
  record.labels =
    role === "archived" || random() < 0.5 ? [] : [pick(LABELS, random())];
  record.documentation = [];
  record.dependencies = dependencies;
  if (role === "finished" || role === "in-progress") {
    record.assignees = [pick(PEOPLE, random())];
  }
  record.createdAt = stamp(index, 0);
  record.updatedAt = stamp(index, role === "finished" ? 86_400_000 : 3_600_000);
  if (role === "finished" && random() < 0.5) {
    record.finalSummary = pick(FINAL_SUMMARIES, random());
  }
  record.blockers = [];
  record.gates = [];
  record.gateEvents = [];
  return JSON.stringify(record);
}

const COMMENT_BODIES = [
  "First pass done; leaving the polish to the review.",
  "Measured on the example project, not on the real one yet.",
  "The corner case is named in the description.",
  "Works with the current data; revisit after the release.",
  "Split off the slow part, it can land on its own.",
  "Kept the old spelling for now, the rename comes later.",
] as const;

const FINAL_SUMMARIES = [
  "shipped",
  "shipped after one rework",
  "done, with the follow-ups filed",
  "landed in the last batch",
  "accepted as is",
] as const;

function questionRecord(
  id: string,
  title: string,
  status: "open" | "answered" | "withdrawn",
  index: number,
  random: () => number,
): string {
  const option = (key: string, label: string, description: string) => ({
    key,
    label,
    description,
  });
  const record: Record<string, unknown> = {
    id,
    title,
    options: [
      option("first", pick(OPTION_LABELS, random()), "the first reading"),
      option("second", pick(OPTION_LABELS, random()), "the second reading"),
      option("third", pick(OPTION_LABELS, random()), "the third reading"),
    ],
    recommended: "first",
    status,
  };
  if (status === "answered") {
    record.answer = {
      choice: "first",
      answeredAt: stamp(index, 86_000),
      actor: pick(PEOPLE, random()),
    };
  }
  if (status === "withdrawn") {
    record.withdrawal = {
      reason: pick(WITHDRAWAL_REASONS, random()),
      by: pick(PEOPLE, random()),
      at: stamp(index, 86_000),
    };
  }
  record.createdAt = stamp(index, 0);
  record.updatedAt = stamp(index, status === "open" ? 0 : 86_000);
  return JSON.stringify(record);
}

const OPTION_LABELS = [
  "Blue",
  "Amber",
  "Green",
  "Slate",
  "Rose",
  "Teal",
] as const;
const WITHDRAWAL_REASONS = [
  "the team answered it on the board instead",
  "the question stopped applying after the rework",
  "asked twice by mistake",
] as const;

function decisionRecord(
  id: string,
  title: string,
  status: "proposed" | "accepted" | "superseded",
  index: number,
  random: () => number,
): string {
  const record: Record<string, unknown> = {
    id,
    title,
    outcome: pick(OUTCOMES, random()),
    status,
  };
  if (status !== "proposed") {
    record.decidedBy = pick(["operator", "opum-doc"] as const, random());
    record.scope = pick(SCOPES, random());
  }
  if (status === "superseded") {
    record.supersedes = [`DEC-${Math.max(1, index - 1)}`];
  }
  return JSON.stringify(record);
}

const OUTCOMES = [
  "the lighter path, with the heavier one behind a flag",
  "the simpler form first; the richer form waits for a real need",
  "keep both, and name which one the page uses",
  "one way only, written down where the team looks",
  "the measured one, with the other on the shelf",
  "start small and let the data decide",
] as const;

const SCOPES = [
  "component:ui",
  "component:docs",
  "component:packaging",
  "component:search",
  "cross-repo",
] as const;

function milestoneRecord(
  id: string,
  title: string,
  status: "open" | "closed",
  taskIds: readonly string[],
  archived: boolean,
  index: number,
): string {
  const record: Record<string, unknown> = {
    id,
    title,
    description: `milestone ${index + 1} of the example project`,
    status,
    taskIds,
  };
  if (archived) record.archived = true;
  return JSON.stringify(record);
}

function draftRecord(id: string, title: string, index: number): string {
  return JSON.stringify({
    id,
    title,
    description: `idea ${index + 1}, parked until a step needs it`,
    labels: [],
    documentation: [],
  });
}

// ------------------------------------------------------------ the project

/** The parent temp folder of one generated project, for cleanup. */
const created: string[] = [];

/** Delete every project the tests made, also when the test failed. */
export function cleanupProjects(): void {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One file for the whole computer: it names the process that holds it. */
const LARGE_LOCK = join(tmpdir(), "otrk18-large-project.lock");
let holdsLargeLock = false;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Wait for the right to make 2,000-task projects. Call it in `beforeAll`,
 * with a time limit that covers another file's tests. */
export async function lockLargeProjects(): Promise<void> {
  for (;;) {
    try {
      writeFileSync(LARGE_LOCK, String(process.pid), { flag: "wx" });
      holdsLargeLock = true;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      // A run that was killed leaves its lock behind.
      const holder = Number(readFileSync(LARGE_LOCK, "utf8"));
      if (holder > 0 && !isAlive(holder)) rmSync(LARGE_LOCK, { force: true });
    } catch {
      // Released meanwhile.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Call it in `afterAll`, after the last project is gone. */
export function unlockLargeProjects(): void {
  if (!holdsLargeLock) return;
  holdsLargeLock = false;
  rmSync(LARGE_LOCK, { force: true });
}

const PROJECT_NAME = "Willowbrook";
const TASK_ID_PREFIX = "DEM";

function workspaceToml(): string {
  return `schemaVersion = 1
name = "${PROJECT_NAME}"
taskIdPrefix = "${TASK_ID_PREFIX}"

[agents]
skill_source = "none"

[tasks]
types = ["feature", "bug", "chore", "docs", "enhancement", "spike"]
priorities = ["low", "medium", "high", "critical"]
`;
}

/** The environment the generator's own git runs in: only PATH (and the
 * Windows basics) is inherited, the author and the dates are fixed, and a
 * global git config cannot leak in. The commit is then byte-identical for the
 * same seed on every run and on every machine. */
function gitEnvironment(
  env: NodeJS.ProcessEnv,
  home: string,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {
    PATH: env.PATH ?? "",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Willowbrook Seed",
    GIT_AUTHOR_EMAIL: "seed@example.invalid",
    GIT_COMMITTER_NAME: "Willowbrook Seed",
    GIT_COMMITTER_EMAIL: "seed@example.invalid",
    GIT_AUTHOR_DATE: "2026-12-20T00:00:00+00:00",
    GIT_COMMITTER_DATE: "2026-12-20T00:00:00+00:00",
  };
  if (process.platform === "win32") {
    for (const name of ["SystemRoot", "TEMP", "TMP", "USERPROFILE"]) {
      const value = env[name];
      if (typeof value === "string") clean[name] = value;
    }
  }
  return clean;
}

function runGit(
  root: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): void {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} exited ${result.status}: ${result.stderr || result.stdout}`,
    );
  }
}

/**
 * Build the example project. Writes every record file directly and commits
 * them, so the tools read a real repository. Deterministic: the same options
 * give the same bytes, and {@link cleanupProjects} removes the project.
 */
export function createProject(options: CreateProjectOptions): Project {
  const { tasks: count, layout, seed } = options;
  const loop = options.loop ?? false;
  if (count === 2000 && !holdsLargeLock)
    throw new Error("call lockLargeProjects() before making 2,000 tasks");
  const random = rng(seed);
  const parent = mkdtempSync(join(tmpdir(), "otrk18-project-"));
  created.push(parent);
  const root = join(parent, "project");
  const home = join(parent, "home");
  mkdirSync(root, { recursive: true });
  mkdirSync(home, { recursive: true });
  const dataDirectory = layout === "new" ? ".opum/tasks" : ".quest";
  const data = join(root, dataDirectory);

  try {
    const recordPlan = plan(count, loop, random);
    const activeTasks: string[] = [];
    /** Every task record as written, for the ready count below. */
    const built: Array<{
      readonly id: string;
      readonly role: Role;
      readonly dependencies: readonly string[];
    }> = [];

    for (let index = 0; index < count; index += 1) {
      const id = `DEM-${index + 1}`;
      const role = recordPlan.roles[index] as Role;
      const title = recordPlan.titles[index] as string;
      let record = taskRecord(id, title, role, index, random, recordPlan);
      if (loop && index >= count - 2) {
        const other = `DEM-${index === count - 2 ? count : count - 1}`;
        const parsed = JSON.parse(record) as { dependencies: string[] };
        parsed.dependencies = [other];
        record = JSON.stringify(parsed);
      }
      const parsed = JSON.parse(record) as { dependencies: string[] };
      built.push({ id, role, dependencies: parsed.dependencies });
      const folder =
        role === "finished"
          ? join(data, "completed")
          : role === "archived"
            ? join(data, "archive", "tasks")
            : join(data, "tasks");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${id}.json`), `${record}\n`);
      if (role !== "finished" && role !== "archived") activeTasks.push(id);
    }

    const questionCount = count === 40 ? 4 : QUESTION_TITLES.length;
    mkdirSync(join(data, "questions"), { recursive: true });
    for (let index = 0; index < questionCount; index += 1) {
      const status: "open" | "answered" | "withdrawn" =
        index === questionCount - 1
          ? "withdrawn"
          : index === questionCount - 2
            ? "answered"
            : "open";
      writeFileSync(
        join(data, "questions", `Q-${index + 1}.json`),
        `${questionRecord(
          `Q-${index + 1}`,
          QUESTION_TITLES[index] ?? "What should the page say first?",
          status,
          index,
          random,
        )}\n`,
      );
    }

    const decisionCount = count === 40 ? 4 : DECISION_TITLES.length;
    const decisions: unknown[] = [];
    for (let index = 0; index < decisionCount; index += 1) {
      const status: "proposed" | "accepted" | "superseded" =
        index === decisionCount - 1
          ? "superseded"
          : index === decisionCount - 2
            ? "accepted"
            : "proposed";
      decisions.push(
        JSON.parse(
          decisionRecord(
            `DEC-${index + 1}`,
            DECISION_TITLES[index] ?? "A decision the example project made",
            status,
            index,
            random,
          ),
        ),
      );
    }

    const milestoneCount = count === 40 ? 3 : MILESTONE_TITLES.length;
    const milestones: unknown[] = [];
    for (let index = 0; index < milestoneCount; index += 1) {
      const status: "open" | "closed" =
        index === milestoneCount - 2 ? "closed" : "open";
      const archived = index === milestoneCount - 1;
      const step = Math.max(1, Math.floor(activeTasks.length / milestoneCount));
      const taskIds =
        index === milestoneCount - 1
          ? []
          : activeTasks.slice(index * step, (index + 1) * step);
      milestones.push(
        JSON.parse(
          milestoneRecord(
            `M-${index + 1}`,
            MILESTONE_TITLES[index] ?? `Milestone ${index + 1}`,
            status,
            taskIds,
            archived,
            index,
          ),
        ),
      );
    }

    writeFileSync(
      join(data, "planning.json"),
      `${JSON.stringify({ milestones, decisions })}\n`,
    );

    const draftCount = count === 40 ? 4 : DRAFT_TITLES.length;
    mkdirSync(join(data, "drafts"), { recursive: true });
    for (let index = 0; index < draftCount; index += 1) {
      writeFileSync(
        join(data, "drafts", `D-${index + 1}.json`),
        `${draftRecord(
          `D-${index + 1}`,
          DRAFT_TITLES[index] ?? `Idea ${index + 1}`,
          index,
        )}\n`,
      );
    }

    writeFileSync(join(data, "workspace.toml"), workspaceToml());

    const env = gitEnvironment(process.env, home);
    runGit(root, ["init", "-q", "-b", "main"], env);
    runGit(root, ["add", "-A"], env);
    runGit(
      root,
      [
        "-c",
        "user.name=Willowbrook Seed",
        "-c",
        "user.email=seed@example.invalid",
        "commit",
        "-q",
        "-m",
        `example project, ${count} tasks, seed ${seed}`,
      ],
      env,
    );

    // The ready rule the tools use, checked against their answer in the tests:
    // an active To Do task whose every dependency is finished. A looped task
    // waits for an active task, so it counts as not ready by the same rule.
    const readyCount = built.filter(
      (entry) =>
        entry.role === "ready" &&
        entry.dependencies.every((dependency) =>
          recordPlan.finishedIds.has(dependency),
        ),
    ).length;

    return {
      root,
      layout,
      dataDirectory,
      taskCount: count,
      readyCount,
      questionCount,
      decisionCount,
      milestoneCount,
      draftCount,
      home,
    };
  } catch (error) {
    // Never leave a half-built 2,000-task project behind.
    cleanupProjects();
    throw error;
  }
}
