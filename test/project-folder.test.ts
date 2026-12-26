// OTRK-18: Tracker shows what Opum Tasks answers in the start folder. Over the
// setups below, the folder shown, the folder read and the folder watched are one
// and the same, and the tasks are the ones `opum-tasks task list` gives there.
import { afterAll, afterEach, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

import { createLive, type LiveView } from "../src/data/live.ts";
import { readFileTimes } from "../src/data/file-times.ts";
import { folderSource, watchedTimes } from "../src/data/project-folder.ts";
import { SENTENCES } from "../src/data/read-once.ts";
import { createRunner } from "../src/data/run-command.ts";
import { planStart, startRuleProject } from "../src/data/start-program.ts";
import { cleanupProjects, createProject } from "./helpers/project.ts";
import { gitFolder, programEnvironment, toolsPath } from "./helpers/tools.ts";

const bin = resolve("dist/bin/opum-tracker.js");
const git = gitFolder();
const TOOLS = toolsPath("1.0.1");

const folders: string[] = [];
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
  cleanupProjects();
});
afterAll(git.remove);

function temporary(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "otrk18-folder-")));
  folders.push(folder);
  return folder;
}

interface Scene {
  /** Where Tracker and Opum Tasks are started. */
  readonly start: string;
  /** The folder whose records both show; null where Opum Tasks refuses. */
  readonly expected: string | null;
  readonly home: string;
  /** PATH, where the programs are not the usual ones. */
  readonly path?: readonly string[];
}

/** Opum Tasks and git installed below `home`, as nvm and ~/.local/bin do it;
 * returns the PATH that finds them there. */
function installBelow(home: string): readonly string[] {
  const modules = join(home, ".nvm", "lib", "node_modules");
  const tasks = join(home, ".nvm", "bin");
  const local = join(home, ".local", "bin");
  cpSync(dirname(TOOLS), modules, { recursive: true, verbatimSymlinks: true });
  mkdirSync(tasks, { recursive: true });
  mkdirSync(local, { recursive: true });
  symlinkSync(
    join("..", "lib", "node_modules", ".bin", "opum-tasks"),
    join(tasks, "opum-tasks"),
  );
  symlinkSync(realpathSync(join(git.folder, "git")), join(local, "git"));
  return [tasks, local];
}

/** Started in the home folder with the programs below it. Links need no special
 * right only outside Windows. */
const AT_HOME: ReadonlyArray<readonly [string, () => Scene]> =
  process.platform === "win32"
    ? []
    : [
        [
          "started in the home folder, a repository, with the programs below it",
          () => {
            const home = repository("home-itself", 70).root;
            const path = installBelow(home);
            return { start: home, expected: home, home, path };
          },
        ],
        [
          "started in the home folder without Git, with the programs below it",
          () => {
            const home = temporary();
            const path = installBelow(home);
            return { start: home, expected: null, home, path };
          },
        ],
      ];

/** A Git repository with tasks, under a name of its own. */
function repository(name: string, seed: number) {
  const project = createProject({ tasks: 40, layout: "new", seed });
  const root = realpathSync(project.root);
  rename(root, name);
  return { ...project, root };
}

function rename(root: string, name: string): void {
  const file = join(root, ".opum", "tasks", "workspace.toml");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(/^name = .*$/m, `name = "${name}"`),
  );
}

function runGit(root: string, home: string, args: readonly string[]): void {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home },
  });
  expect(result.status, `git ${args.join(" ")}: ${result.stderr}`).toBe(0);
}

/** A folder with its own tasks and no Git, below `parent`. */
function withoutGit(parent: string, name: string, seed: number): string {
  const project = createProject({ tasks: 40, layout: "new", seed });
  const folder = join(parent, "work", name);
  cpSync(join(project.root, ".opum"), join(folder, ".opum"), {
    recursive: true,
  });
  rename(folder, name);
  return folder;
}

const SETUPS: ReadonlyArray<readonly [string, () => Scene]> = [
  [
    "the home folder is a repository, the folder below has tasks and no .git",
    () => {
      const above = repository("at-home", 61);
      const start = withoutGit(above.root, "notes", 62);
      return { start, expected: above.root, home: above.root };
    },
  ],
  [
    "the home folder is a repository, the folder below has no tasks and no .git",
    () => {
      const above = repository("at-home-too", 69);
      const start = join(above.root, "work", "empty");
      mkdirSync(start, { recursive: true });
      return { start, expected: above.root, home: above.root };
    },
  ],
  [
    "an ordinary subfolder",
    () => {
      const project = repository("ordinary", 63);
      const start = join(project.root, "src", "deep");
      mkdirSync(start, { recursive: true });
      return { start, expected: project.root, home: project.home };
    },
  ],
  [
    "a linked worktree",
    () => {
      const project = repository("linked", 64);
      runGit(project.root, project.home, ["add", "-A"]);
      runGit(project.root, project.home, [
        "-c",
        "user.name=Seed",
        "-c",
        "user.email=seed@example.invalid",
        "commit",
        "-q",
        "-m",
        "name",
      ]);
      const tree = join(temporary(), "tree");
      runGit(project.root, project.home, [
        "worktree",
        "add",
        "-q",
        tree,
        "-b",
        "other",
      ]);
      return { start: tree, expected: tree, home: project.home };
    },
  ],
  [
    "a submodule",
    () => {
      const outer = repository("outer", 65);
      const inner = repository("inner", 66);
      runGit(inner.root, inner.home, ["add", "-A"]);
      runGit(inner.root, inner.home, [
        "-c",
        "user.name=Seed",
        "-c",
        "user.email=seed@example.invalid",
        "commit",
        "-q",
        "-m",
        "name",
      ]);
      runGit(outer.root, outer.home, [
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        inner.root,
        "part",
      ]);
      const start = join(outer.root, "part");
      return { start, expected: start, home: outer.home };
    },
  ],
  [
    "tasks, and no Git anywhere above",
    () => {
      const home = temporary();
      const start = withoutGit(home, "loose", 67);
      return { start, expected: null, home };
    },
  ],
  [
    "a start through a symbolic link",
    () => {
      const project = repository("behind-a-link", 68);
      const real = join(project.root, "src");
      mkdirSync(real);
      const start = join(temporary(), "link");
      symlinkSync(real, start, "junction");
      return { start, expected: project.root, home: project.home };
    },
  ],
];

interface Task {
  readonly id: string;
  readonly title: string;
}

const listed = (tasks: readonly Task[]) =>
  tasks.map(({ id, title }) => `${id} ${title}`).sort();

function environment(scene: Scene): NodeJS.ProcessEnv {
  return programEnvironment(
    scene.path ?? [TOOLS, git.folder, dirname(process.execPath)],
    scene.home,
  );
}

/** `opum-tasks task list` in the start folder; null when it refuses. */
async function opumTasks(scene: Scene): Promise<string[] | null> {
  const plan = await planStart(
    "opum-tasks",
    ["task", "list", "--include-archived", "--fields", "id,title", "--json"],
    {
      project: await startRuleProject(scene.start, scene.home),
      startFolder: scene.start,
      env: {
        ...environment(scene),
        PATH: (scene.path ?? [TOOLS, process.env.PATH ?? ""]).join(delimiter),
      },
    },
  );
  const result = spawnSync(plan.argv[0], plan.argv.slice(1), {
    cwd: scene.start,
    env: plan.env,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.status !== 0) return null;
  return listed((JSON.parse(result.stdout) as { data: Task[] }).data);
}

function tracker(scene: Scene) {
  return spawnSync(process.execPath, [bin, "--root", scene.start, "--json"], {
    env: environment(scene),
    encoding: "utf8",
    timeout: 60_000,
  });
}

/** The page's view of the scene, and every folder whose files it looked at. */
async function follow(scene: Scene) {
  const env = environment(scene);
  // The page runs in this process: its home folder is the scene's, as the
  // program's is.
  const before = process.env.HOME;
  process.env.HOME = scene.home;
  stops.push(async () => {
    process.env.HOME = before;
  });
  const runner = createRunner({
    project: await startRuleProject(scene.start, scene.home),
    startFolder: scene.start,
    env,
  });
  const watched = new Set<string>();
  const live = createLive({
    startFolder: scene.start,
    runner,
    env,
    readTimes: (root) => {
      watched.add(realpathSync(root));
      return readFileTimes(root);
    },
  });
  stops.push(() => live.stop());
  let view: LiveView | undefined;
  live.subscribe(() => {
    view = live.current();
  });
  return { watched, view: () => view };
}

async function until(what: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!what()) {
    if (Date.now() > end) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** A version of its own in the folder, which shows whose package.json is read. */
function version(folder: string, value: string): void {
  writeFileSync(join(folder, "package.json"), `{"version":"${value}"}`);
}

function retitle(folder: string, title: string): void {
  const file = join(folder, ".opum", "tasks", "tasks", "DEM-2.json");
  const record = JSON.parse(readFileSync(file, "utf8")) as { title: string };
  writeFileSync(file, `${JSON.stringify({ ...record, title })}\n`);
}

test.each([...SETUPS, ...AT_HOME])(
  "%s",
  { timeout: 120_000 },
  async (_name, make) => {
    const scene = make();
    version(scene.start, "1.1.1");
    // The folder above the start folder has a version of its own.
    const above =
      scene.expected !== null &&
      realpathSync(scene.expected) !== realpathSync(scene.start);
    if (above) version(scene.expected as string, "2.2.2");
    const release = above ? "2.2.2" : "1.1.1";
    const tasks = await opumTasks(scene);
    const printed = tracker(scene);

    if (scene.expected === null) {
      expect(tasks, "Opum Tasks refuses").toBeNull();
      expect(printed.stdout).toBe("");
      expect(printed.stderr).toBe(
        `opum-tracker: ${SENTENCES.notAGitProject}\n`,
      );
      expect(printed.status).toBe(1);
      return;
    }

    const expected = realpathSync(scene.expected);
    const name = /^name = "(.*)"$/m.exec(
      readFileSync(join(expected, ".opum", "tasks", "workspace.toml"), "utf8"),
    )?.[1];

    expect(tasks).not.toBeNull();
    expect(printed.status, printed.stderr).toBe(0);
    const data = JSON.parse(printed.stdout) as {
      repository: string;
      issues: Task[];
      release: { packageVersion: string };
    };
    expect(data.repository).toBe(name);
    expect(data.release.packageVersion).toBe(release);
    expect(listed(data.issues)).toEqual(tasks);

    const page = await follow(scene);
    await until(() => page.view()?.state === "current");
    expect(page.view()?.repository).toBe(name);
    await until(() => page.view()?.release?.packageVersion === release);
    retitle(expected, "Changed while the page is open");
    await until(() =>
      JSON.stringify(page.view()?.view).includes(
        "Changed while the page is open",
      ),
    );
    expect([...page.watched]).toEqual([expected]);
  },
);

test("in the first setup the rule for starting programs keeps the start folder", async () => {
  const [, make] = SETUPS[0] as (typeof SETUPS)[number];
  const scene = make();
  expect(await startRuleProject(scene.start, scene.home)).toBe(scene.start);
});

test("a git init while Git is being asked shows at the next look", async () => {
  const start = temporary();
  const folders = folderSource(start);
  const runner = {
    // Answers as before the init, which has happened by then.
    ask: async () => {
      mkdirSync(join(start, ".git"));
      return { kind: "ok" as const, stdout: `${start}\n` };
    },
    stop: async () => {},
  };
  const look = async () => {
    const times = await watchedTimes(
      start,
      await folders.forLook(runner),
      async () => ({ entries: new Map(), vanished: false }),
    );
    return [...times.entries.keys()];
  };
  const entry = `git:${join(start, ".git")}`;
  expect(await look()).not.toContain(entry);
  expect(await look()).toContain(entry);
});

test("a quiet page notices a git init in the start folder", {
  timeout: 120_000,
}, async () => {
  const [, make] = SETUPS[0] as (typeof SETUPS)[number];
  const scene = make();
  const page = await follow(scene);
  await until(() => page.view()?.repository === "at-home");
  runGit(scene.start, scene.home, ["init", "-q"]);
  await until(
    () =>
      page.view()?.state === "current" && page.view()?.repository === "notes",
  );
});
