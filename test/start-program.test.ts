// OTRK-18, spec test 20: the tracker starts a program only from an absolute
// PATH folder outside the project. Fake git, opum-tasks, quest, opum-context,
// lore and node inside the project are never started, also when PATH holds an
// empty entry, ".", a relative folder, a folder in the project, its
// node_modules/.bin, or a link from outside into the project. The positive
// controls prove the same fakes in a folder outside the project do start, so
// the test can see them.
import { afterAll, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  findProgram,
  planStart,
  startRefusal,
  startRuleProject,
  type StartOptions,
  type StartPlan,
} from "../src/data/start-program.ts";
import { readRelease } from "./helpers/release.ts";

const NAMES = [
  "git",
  "opum-tasks",
  "quest",
  "opum-context",
  "lore",
  "node",
] as const;

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** A fake program that appends its received argv to a marker when it starts.
 * The shebang names the real Node absolutely, so a fake `node` does not recurse
 * into itself. */
function writeFake(directory: string, name: string, marker: string): string {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, name);
  writeFileSync(
    file,
    `#!${process.execPath}\nconst fs = require("node:fs");\nfs.appendFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

function runPlan(plan: StartPlan) {
  return spawnSync(plan.argv[0], plan.argv.slice(1), {
    encoding: "utf8",
    env: plan.env,
    timeout: 10_000,
  });
}

interface Work {
  readonly root: string;
  readonly project: string;
  readonly outside: string;
  readonly link: string;
  readonly home: string;
  readonly markers: Record<string, string>;
}

/**
 * The scene of test 20: a project with fakes at its root, in its bin folder
 * and in its node_modules/.bin, the same fakes in a folder outside the
 * project, and a link from outside into the project's bin folder.
 */
function scene(): Work {
  const root = tempDir("otrk18-start-");
  const project = join(root, "project");
  const outside = join(root, "outside");
  const link = join(root, "link");
  const home = join(root, "home");
  const markers: Record<string, string> = {};
  mkdirSync(home);
  for (const name of NAMES) {
    const marker = join(root, `started-${name}.txt`);
    markers[name] = marker;
    writeFake(project, name, marker);
    writeFake(join(project, "bin"), name, marker);
    writeFake(join(project, "node_modules", ".bin"), name, marker);
    writeFake(outside, name, marker);
  }
  symlinkSync(join(project, "bin"), link);
  return { root, project, outside, link, home, markers };
}

function baseOptions(work: Work): StartOptions {
  return { project: work.project, startFolder: work.project, env: {} };
}

/** PATH of the given entries only, so the negative cases cannot see the
 * positive control's folder. */
function pathWith(entries: readonly string[]): string {
  return entries.join(delimiter);
}

function markerLines(marker: string): readonly string[] {
  if (!existsSync(marker)) return [];
  return readFileSync(marker, "utf8")
    .trimEnd()
    .split("\n")
    .filter((line) => line !== "");
}

test("fakes in the project never start, for each PATH entry of test 20", async () => {
  const work = scene();
  const entries: readonly (readonly string[])[] = [
    // An empty entry means the current folder; the fake sits at the root.
    ["", ""],
    // "." names the current folder the same way.
    ["."],
    // A relative folder resolves against the current folder.
    ["bin"],
    // A folder in the project, absolute.
    [join(work.project, "bin")],
    // The project's own node_modules/.bin.
    [join(work.project, "node_modules", ".bin")],
    // A link from outside into the project's bin folder.
    [work.link],
  ];
  for (const kind of entries) {
    const env = { PATH: pathWith(kind), HOME: work.home };
    for (const name of NAMES) {
      expect(
        await findProgram(name, { ...baseOptions(work), env }),
        `${name} via ${JSON.stringify(kind)}`,
      ).toBeNull();
      let thrown: unknown;
      try {
        await planStart(name, ["arg"], { ...baseOptions(work), env });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).not.toBeNull();
      expect((thrown as NodeJS.ErrnoException).code).toBe("ENOENT");
      expect(startRefusal(thrown)).toBeNull();
      expect(
        markerLines(work.markers[name] ?? ""),
        `${name} via ${JSON.stringify(kind)}`,
      ).toEqual([]);
    }
  }
});

test("the project folder itself on PATH is not a hit", async () => {
  const work = scene();
  const env = { PATH: pathWith([work.project]), HOME: work.home };
  for (const name of NAMES) {
    expect(await findProgram(name, { ...baseOptions(work), env })).toBeNull();
  }
});

// The fakes are POSIX shebang scripts; on Windows the same start proof runs
// in the CI start-file job (scripts/prove-start-file.mjs) with real programs.
test.skipIf(process.platform === "win32")(
  "positive control: the same fakes outside the project do start, and their arguments arrive whole",
  async () => {
    const work = scene();
    const env = { PATH: work.outside, HOME: work.home };
    const args = ["--root", "a folder with spaces", 'quote"amp&percent%', ""];
    for (const name of NAMES) {
      const plan = await planStart(name, args, { ...baseOptions(work), env });
      expect(plan.argv[0]).toBe(process.execPath);
      expect(plan.argv[1]).toBe(realpathSync.native(join(work.outside, name)));
      const result = runPlan(plan);
      expect(result.status).toBe(0);
      expect(markerLines(work.markers[name] ?? "")).toEqual([
        JSON.stringify(args),
      ]);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a link in a folder outside the project to a program inside it is not started",
  async () => {
    const work = scene();
    const linked = join(work.root, "linked");
    mkdirSync(linked);
    for (const name of NAMES) {
      symlinkSync(join(work.project, "bin", name), join(linked, name));
    }
    const options = { ...baseOptions(work), env: { PATH: linked } };
    for (const name of NAMES) {
      expect(await findProgram(name, options), name).toBeNull();
      await expect(planStart(name, [], options)).rejects.toThrow(/not found/);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "on Windows a command file that names a Node file leading into the project starts nothing",
  async () => {
    const work = scene();
    const dir = tempDir("otrk18-win-");
    writeFileSync(
      join(dir, "fake.CMD"),
      '"%_prog%"  "%dp0%\\fake.js" %*\r\nnode\r\n',
    );
    writeFileSync(join(work.project, "entry.js"), "");
    symlinkSync(join(work.project, "entry.js"), join(dir, "fake.js"));
    let thrown: unknown;
    try {
      await planStart("fake", [], {
        platform: "win32",
        project: work.project,
        startFolder: work.project,
        env: { Path: dir, PATHEXT: ".CMD" },
      });
    } catch (error) {
      thrown = error;
    }
    expect(startRefusal(thrown)).toContain("Nothing was started");
  },
);

test.skipIf(process.platform === "win32")(
  "a Node program is started by the Node that runs Tracker: another node first on PATH is not used, and none is needed",
  async () => {
    const work = scene();
    const other = join(work.root, "other");
    const programs = join(work.root, "programs");
    const otherMarker = join(work.root, "started-other-node.txt");
    const marker = join(work.root, "started-program.txt");
    writeFake(other, "node", otherMarker);
    for (const [name, line] of [
      ["by-env", "#!/usr/bin/env node"],
      ["by-path", "#!/nowhere/bin/node"],
    ] as const) {
      mkdirSync(programs, { recursive: true });
      writeFileSync(
        join(programs, name),
        `${line}\nrequire("node:fs").appendFileSync(${JSON.stringify(marker)}, "ran\\n");\n`,
      );
      chmodSync(join(programs, name), 0o755);
    }
    for (const path of [pathWith([other, programs]), programs]) {
      for (const name of ["by-env", "by-path"]) {
        rmSync(marker, { force: true });
        const plan = await planStart(name, [], {
          ...baseOptions(work),
          env: { PATH: path },
        });
        expect(plan.argv[0]).toBe(process.execPath);
        expect(runPlan(plan).status, `${name} with ${path}`).toBe(0);
        expect(markerLines(marker)).toEqual(["ran"]);
        expect(markerLines(otherMarker)).toEqual([]);
      }
    }
  },
);

/** True when the disk the tests write to takes another spelling in upper or
 * lower case for the same folder. */
function diskIgnoresCase(): boolean {
  const dir = tempDir("otrk18-case-");
  mkdirSync(join(dir, "probe"));
  return existsSync(join(dir, "PROBE"));
}

test.skipIf(!diskIgnoresCase())(
  "upper and lower case: another spelling of the project is the project (skipped when the disk tells case apart)",
  async () => {
    const work = scene();
    const shouting = join(work.root, "PROJECT", "bin");
    for (const [project, entry] of [
      [work.project, shouting],
      [join(work.root, "PROJECT"), join(work.project, "bin")],
    ] as const) {
      for (const name of NAMES) {
        const file = process.platform === "win32" ? `${name}.EXE` : name;
        writeFake(join(work.project, "bin"), file, work.markers[name] ?? "");
        expect(
          await findProgram(name, {
            project,
            startFolder: project,
            env: { PATH: entry },
          }),
          `${name} in ${entry} for ${project}`,
        ).toBeNull();
      }
    }
  },
);

/** A repository with a fake git in its node_modules/.bin at the top and a
 * subfolder with its own .quest/, and the same fake git outside it. */
function repositoryScene(dotGit: "folder" | "file") {
  const root = tempDir("otrk18-repo-");
  const repository = join(root, "repository");
  const subfolder = join(repository, "packages", "app");
  const inside = join(repository, "node_modules", ".bin");
  const outside = join(root, "outside");
  const marker = join(root, "started-git.txt");
  mkdirSync(join(subfolder, ".quest"), { recursive: true });
  if (dotGit === "folder") mkdirSync(join(repository, ".git"));
  else writeFileSync(join(repository, ".git"), "gitdir: ../elsewhere\n");
  writeFake(inside, "git", marker);
  writeFake(outside, "git", marker);
  return { root, subfolder, inside, outside, marker };
}

/** Read the release as Tracker does, started in `folder` with this PATH. */
async function readReleaseWith(path: string, folder: string): Promise<void> {
  const before = process.env.PATH;
  process.env.PATH = path;
  try {
    await readRelease(folder, { warn: () => {} });
  } finally {
    process.env.PATH = before;
  }
}

test.skipIf(process.platform === "win32").each(["folder", "file"] as const)(
  "started in a subfolder, a git at the top of the repository never starts (.git as a %s)",
  async (dotGit) => {
    const work = repositoryScene(dotGit);
    await readReleaseWith(work.inside, work.subfolder);
    expect(markerLines(work.marker)).toEqual([]);
    // Positive control: the same git outside the repository does start.
    await readReleaseWith(work.outside, work.subfolder);
    expect(markerLines(work.marker).length).toBeGreaterThan(0);
  },
);

test.skipIf(process.platform === "win32")(
  "a start folder reached through a link belongs to the repository it leads into",
  async () => {
    const work = repositoryScene("folder");
    const link = join(work.root, "link");
    symlinkSync(work.subfolder, link);
    await readReleaseWith(work.inside, link);
    expect(markerLines(work.marker)).toEqual([]);
    await readReleaseWith(work.outside, link);
    expect(markerLines(work.marker).length).toBeGreaterThan(0);
  },
);

/** `.git` as a folder, or as the file a worktree has. */
function writeDotGit(folder: string, dotGit: "folder" | "file"): void {
  if (dotGit === "folder") mkdirSync(join(folder, ".git"));
  else writeFileSync(join(folder, ".git"), "gitdir: ../elsewhere\n");
}

/** A home folder inside a folder above it, and a start folder below home, with
 * a fake git in home/bin and one in the start folder's node_modules/.bin. */
function homeScene() {
  const above = tempDir("otrk18-home-");
  const home = join(above, "home");
  const start = join(home, "work", "notes");
  const inHome = join(home, "bin");
  const inStart = join(start, "node_modules", ".bin");
  const homeMarker = join(above, "started-home-git.txt");
  const startMarker = join(above, "started-start-git.txt");
  mkdirSync(start, { recursive: true });
  writeFake(inHome, "git", homeMarker);
  writeFake(inStart, "git", startMarker);
  return { above, home, start, inHome, inStart, homeMarker, startMarker };
}

const HOME_CASES = (["home", "above"] as const).flatMap((where) =>
  (["folder", "file"] as const).map((dotGit) => ({ where, dotGit })),
);

test.skipIf(process.platform === "win32").each(HOME_CASES)(
  "a .git in the $where folder (as a $dotGit) is not the project: a program in home/bin starts, one in the start folder does not",
  async ({ where, dotGit }) => {
    const work = homeScene();
    writeDotGit(where === "home" ? work.home : work.above, dotGit);
    const options = {
      project: await startRuleProject(work.start, work.home),
      startFolder: work.start,
      env: { PATH: pathWith([work.inStart, work.inHome]) },
    };
    expect(runPlan(await planStart("git", [], options)).status).toBe(0);
    expect(markerLines(work.homeMarker).length).toBe(1);
    expect(markerLines(work.startMarker)).toEqual([]);
  },
);

/** A home folder with a git below it in .nvm/bin, one directly in it and one
 * in its node_modules/.bin, which is a link as npm makes it; and links from
 * folders below home to the last two. */
function homeStartScene() {
  const above = tempDir("otrk18-at-home-");
  const home = join(above, "home");
  const below = join(home, ".nvm", "bin");
  const dotBin = join(home, "node_modules", ".bin");
  const toDirect = join(home, "tools", "direct");
  const toDotBin = join(home, "tools", "dot-bin");
  const belowMarker = join(above, "started-below-git.txt");
  const refusedMarker = join(above, "started-refused-git.txt");
  writeFake(below, "git", belowMarker);
  writeFake(home, "git", refusedMarker);
  writeFake(join(home, "node_modules", "made-up"), "git", refusedMarker);
  for (const folder of [dotBin, toDirect, toDotBin])
    mkdirSync(folder, { recursive: true });
  symlinkSync(join("..", "made-up", "git"), join(dotBin, "git"));
  symlinkSync(join(home, "git"), join(toDirect, "git"));
  symlinkSync(join(dotBin, "git"), join(toDotBin, "git"));
  const entries = { home, dotBin, toDirect, toDotBin };
  return { above, home, below, entries, belowMarker, refusedMarker };
}

const AT_HOME_CASES = [
  { title: "directly in home", entry: "home" },
  { title: "in home/node_modules/.bin", entry: "dotBin" },
  { title: "behind a link to one directly in home", entry: "toDirect" },
  { title: "behind a link to home/node_modules/.bin", entry: "toDotBin" },
] as const;

const AT_HOME = AT_HOME_CASES.flatMap((found) =>
  [false, true].map((dotGit) => ({ ...found, dotGit })),
);

test.skipIf(process.platform === "win32").each(AT_HOME)(
  "started in home (.git: $dotGit): a git $title does not start, the next one on PATH does",
  async ({ entry, dotGit }) => {
    const work = homeStartScene();
    if (dotGit) writeDotGit(work.home, "folder");
    const project = await startRuleProject(work.home, work.home);
    expect(project).toBeNull();
    const options = {
      project,
      startFolder: work.home,
      env: { PATH: pathWith([work.entries[entry], work.below]) },
    };
    expect(await findProgram("git", options)).toBe(join(work.below, "git"));
    expect(runPlan(await planStart("git", [], options)).status).toBe(0);
    expect(markerLines(work.belowMarker).length).toBe(1);
    expect(markerLines(work.refusedMarker)).toEqual([]);
  },
);

test.skipIf(process.platform === "win32").each([false, true])(
  "started above home (.git: %s): a git directly there does not start, one below home does",
  async (dotGit) => {
    const work = homeStartScene();
    if (dotGit) writeDotGit(work.above, "folder");
    writeFake(work.above, "git", join(work.above, "started-above-git.txt"));
    const project = await startRuleProject(work.above, work.home);
    expect(project).toBeNull();
    const options = {
      project,
      startFolder: work.above,
      env: { PATH: pathWith([work.above, work.below]) },
    };
    expect(await findProgram("git", options)).toBe(join(work.below, "git"));
  },
);

test.skipIf(process.platform === "win32").each(["folder", "file"] as const)(
  "a repository below home stays the project when home and the folder above it have .git too (.git as a %s)",
  async (dotGit) => {
    const work = homeScene();
    writeDotGit(work.above, "folder");
    writeDotGit(work.home, "folder");
    const repository = join(work.home, "work");
    writeDotGit(repository, dotGit);
    const top = join(repository, "node_modules", ".bin");
    const topMarker = join(work.above, "started-top-git.txt");
    writeFake(top, "git", topMarker);
    const options = {
      project: await startRuleProject(work.start, work.home),
      startFolder: work.start,
      env: { PATH: pathWith([top, work.inHome]) },
    };
    expect(runPlan(await planStart("git", [], options)).status).toBe(0);
    expect(markerLines(topMarker)).toEqual([]);
    expect(markerLines(work.homeMarker).length).toBe(1);
  },
);

test("the home folder is compared by its real path, and one that does not exist sets no limit", async () => {
  const work = homeScene();
  writeDotGit(work.home, "folder");
  const link = join(work.above, "home-link");
  // A junction needs no special right on Windows; elsewhere the type is unused.
  symlinkSync(work.home, link, "junction");
  expect(await startRuleProject(work.start, link)).toBe(work.start);
  if (diskIgnoresCase()) {
    expect(await startRuleProject(work.start, join(work.above, "HOME"))).toBe(
      work.start,
    );
  }
  expect(await startRuleProject(work.start, join(work.above, "missing"))).toBe(
    realpathSync.native(work.home),
  );
});

test("without a home argument the home folder of the process counts", () => {
  const work = homeScene();
  writeDotGit(work.home, "folder");
  const built = pathToFileURL(resolve("dist/data/start-program.js")).href;
  const script = `const { startRuleProject } = await import(${JSON.stringify(built)});
process.stdout.write(await startRuleProject(${JSON.stringify(work.start)}));`;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      encoding: "utf8",
      env: { ...process.env, HOME: work.home, USERPROFILE: work.home },
      timeout: 10_000,
    },
  );
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(work.start);
});

test("a relative folder and an empty entry never count even when the fakes sit in the current folder", async () => {
  const work = scene();
  const before = process.cwd();
  process.chdir(work.project);
  try {
    for (const entry of ["", ".", "bin"]) {
      const env = { PATH: pathWith([entry]), HOME: work.home };
      for (const name of NAMES) {
        expect(
          await findProgram(name, { ...baseOptions(work), env }),
        ).toBeNull();
      }
    }
  } finally {
    process.chdir(before);
  }
});

test("the started program gets the same cleaned PATH and no current-folder lookup", async () => {
  const work = scene();
  const missing = join(work.root, "does-not-exist");
  const env = {
    PATH: [
      "",
      ".",
      "relative",
      join(work.project, "bin"),
      join(work.project, "node_modules", ".bin"),
      work.link,
      missing,
      work.outside,
      dirname(process.execPath),
    ].join(delimiter),
    HOME: work.home,
  };
  const plan = await planStart("git", [], { ...baseOptions(work), env });
  expect(plan.env.PATH).toBe(
    [work.outside, dirname(process.execPath)].join(delimiter),
  );
  expect(plan.env.NoDefaultCurrentDirectoryInExePath).toBe("1");
  expect(plan.env.HOME).toBe(work.home);
});

test("a command that is a path is refused: the tracker looks up names only", async () => {
  const work = scene();
  for (const command of ["./git", join(work.outside, "git"), "bin\\git"]) {
    let thrown: unknown;
    try {
      await planStart(command, [], {
        ...baseOptions(work),
        env: { PATH: work.outside },
      });
    } catch (error) {
      thrown = error;
    }
    expect(startRefusal(thrown)).not.toBeNull();
  }
});

// The Windows fixtures below are spelled as the lookup asks for them: the
// probe appends the PATHEXT extensions it narrowed (uppercase .EXE, .CMD,
// .BAT), and a case-sensitive file system must find that exact name. Windows
// itself ignores case, so the same spelling is the one a real probe uses.
test("on Windows a command file is read for the Node program behind it, which Tracker's own Node starts", async () => {
  const work = scene();
  const dir = tempDir("otrk18-win-");
  const fakeNode = join(dir, "node.exe");
  writeFileSync(fakeNode, "unused");
  // The npm shape: node.exe is named, and the real entry is `%dp0%\fake.js`.
  writeFileSync(
    join(dir, "fake.CMD"),
    '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n"%_prog%"  "%dp0%\\fake.js" %*\r\n',
  );
  writeFileSync(join(dir, "fake.js"), "export {};\n");
  const trackerNode = join(dir, "tracker-node", "node.exe");
  const plan = await planStart("fake", ['a&b%c"d'], {
    platform: "win32",
    project: work.project,
    startFolder: work.project,
    env: { Path: dir, PATHEXT: ".CMD;.EXE" },
    node: trackerNode,
  });
  // The Node that runs the tracker starts the entry, never the node.exe beside it.
  expect(plan.argv[0]).toBe(trackerNode);
  expect(plan.argv[1]).toBe(realpathSync.native(join(dir, "fake.js")));
  expect(plan.argv[2]).toBe('a&b%c"d');
});

test("on Windows a command file without a Node program behind it starts nothing", async () => {
  const work = scene();
  const dir = tempDir("otrk18-win-");
  writeFileSync(join(dir, "fake.CMD"), "@ECHO off\r\necho hello\r\n");
  let thrown: unknown;
  try {
    await planStart("fake", [], {
      platform: "win32",
      project: work.project,
      startFolder: work.project,
      env: { Path: dir, PATHEXT: ".CMD;.EXE" },
    });
  } catch (error) {
    thrown = error;
  }
  const refusal = startRefusal(thrown);
  expect(refusal).not.toBeNull();
  expect(refusal).toContain("Nothing was started");
  expect(refusal).toContain("fake.CMD");
});

/** A command file that only names a second one, as yarn's global one does. */
function writeForward(file: string, next: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `@ECHO off\r\n"%~dp0\\${next}" %*\r\n`);
}

/** A command file in npm's shape, and the Node file it names. */
function writeNodeCommand(file: string, entry: string): string {
  const script = join(dirname(file), ...entry.split("\\"));
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, "export {};\n");
  writeFileSync(file, `@ECHO off\r\nnode  "%dp0%\\${entry}" %*\r\n`);
  return script;
}

/** Started in an injected home folder on Windows, with home/tools on PATH. */
async function windowsHomeScene() {
  const home = realpathSync.native(tempDir("otrk18-win-home-"));
  const tools = join(home, "tools");
  mkdirSync(tools);
  const options: StartOptions = {
    platform: "win32",
    project: await startRuleProject(home, home),
    startFolder: home,
    env: { Path: tools, PATHEXT: ".CMD;.EXE" },
  };
  return { home, tools, options };
}

async function refusalOf(options: StartOptions): Promise<string | null> {
  try {
    await planStart("opum-tasks", [], options);
  } catch (error) {
    return startRefusal(error);
  }
  return null;
}

test("on Windows, started in home, a command file that leads to one in home's node_modules/.bin starts nothing", async () => {
  const { home, tools, options } = await windowsHomeScene();
  writeForward(
    join(tools, "opum-tasks.CMD"),
    "..\\node_modules\\.bin\\opum-tasks.cmd",
  );
  const bin = join(home, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeNodeCommand(join(bin, "opum-tasks.cmd"), "..\\@opum-ai\\tasks\\cli.js");
  expect(await refusalOf(options)).toContain("Nothing was started");
});

test("on Windows, started in home, a command file that leads to one directly in home starts nothing", async () => {
  const { home, tools, options } = await windowsHomeScene();
  writeForward(join(tools, "opum-tasks.CMD"), "..\\opum-tasks.cmd");
  writeNodeCommand(join(home, "opum-tasks.cmd"), "below\\cli.js");
  expect(await refusalOf(options)).toContain("Nothing was started");
});

test("on Windows, started in home, a chain of command files below home starts", async () => {
  const { home, tools, options } = await windowsHomeScene();
  writeForward(
    join(tools, "opum-tasks.CMD"),
    "..\\global\\node_modules\\.bin\\opum-tasks.cmd",
  );
  const bin = join(home, "global", "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  const script = writeNodeCommand(
    join(bin, "opum-tasks.cmd"),
    "..\\package\\cli.js",
  );
  const plan = await planStart("opum-tasks", [], options);
  expect(plan.argv[1]).toBe(script);
});

test("on Windows a command file in the project on the way starts nothing, though the Node file is outside", async () => {
  const work = scene();
  const outside = join(work.root, "windows");
  // outside\opum-tasks.CMD -> project\opum-tasks.cmd -> outside\cli.js
  writeForward(join(outside, "opum-tasks.CMD"), "..\\project\\opum-tasks.cmd");
  writeFileSync(
    join(work.project, "opum-tasks.cmd"),
    `@ECHO off\r\nnode  "%dp0%\\..\\windows\\cli.js" %*\r\n`,
  );
  writeFileSync(join(outside, "cli.js"), "export {};\n");
  expect(
    await refusalOf({
      platform: "win32",
      project: work.project,
      startFolder: work.project,
      env: { Path: outside, PATHEXT: ".CMD;.EXE" },
    }),
  ).toContain("Nothing was started");
});

test("on Windows a program that is not a Node program is started only as an .exe", async () => {
  const work = scene();
  const dir = tempDir("otrk18-win-");
  writeFileSync(join(dir, "tool.EXE"), "");
  writeFileSync(join(dir, "tool.COM"), "");
  writeFileSync(join(dir, "bare"), "");
  const options = {
    platform: "win32" as const,
    project: work.project,
    startFolder: work.project,
    env: { Path: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" },
  };
  // The candidate carries the PATHEXT spelling, as it would on Windows.
  expect(await findProgram("tool", options)).toBe(join(dir, "tool.EXE"));
  const plan = await planStart("tool", [], options);
  expect(plan.argv[0]).toBe(join(dir, "tool.EXE"));
  // The .COM and the extensionless file are never a hit, whatever PATHEXT says.
  expect(await findProgram("other", options)).toBeNull();
  const env = { ...options.env, PATHEXT: ".COM" };
  writeFileSync(join(dir, "only.EXE"), "");
  // A PATHEXT without .exe still finds the .exe: it is the one extension the
  // tracker starts, whatever PATHEXT lists.
  expect(await findProgram("only", { ...options, env })).toBe(
    join(dir, "only.EXE"),
  );
});

test("on Windows the cleaned PATH keeps only absolute folders outside the project", async () => {
  const work = scene();
  writeFake(work.outside, "git.EXE", join(work.root, "started-win-git.txt"));
  const dir = tempDir("otrk18-win-");
  const env = {
    Path: [
      `".;quoted"`,
      `"${dir}"`,
      `"${work.outside}"`,
      `"${work.project}\\bin"`,
    ].join(";"),
    HOME: work.home,
  };
  const plan = await planStart("git", [], {
    platform: "win32",
    project: work.project,
    startFolder: work.project,
    env,
  });
  // The cleaned PATH carries the unquoted folder names.
  expect(plan.env.Path).toBe(`${dir};${work.outside}`);
});

/**
 * A start folder two folders below `above`, a fake git in the
 * node_modules/.bin of `above` and one in its bin folder, and a link from an
 * outside folder to that .bin.
 */
function aboveScene() {
  const above = tempDir("otrk18-above-");
  const repository = join(above, "a");
  const start = join(repository, "b");
  const bin = join(above, "node_modules", ".bin");
  const plain = join(above, "bin");
  const outside = tempDir("otrk18-above-outside-");
  const link = join(outside, "link");
  const binMarker = join(above, "started-bin-git.txt");
  const plainMarker = join(above, "started-plain-git.txt");
  mkdirSync(start, { recursive: true });
  writeFake(bin, "git", binMarker);
  writeFake(plain, "git", plainMarker);
  symlinkSync(bin, link, "junction");
  const options = async (path: readonly string[]): Promise<StartOptions> => ({
    project: await startRuleProject(start, join(above, "no-home")),
    startFolder: start,
    env: { PATH: pathWith(path) },
  });
  return {
    above,
    repository,
    bin,
    plain,
    outside,
    link,
    binMarker,
    plainMarker,
    options,
  };
}

const ABOVE_CASES = [
  { title: "without .git", dotGit: false, through: "bin" },
  { title: "above a repository", dotGit: true, through: "bin" },
  { title: "reached through a link", dotGit: false, through: "link" },
] as const;

test.skipIf(process.platform === "win32").each(ABOVE_CASES)(
  "a git in the node_modules/.bin of a folder above does not start ($title), one in its bin folder does",
  async ({ dotGit, through }) => {
    const work = aboveScene();
    if (dotGit) writeDotGit(work.repository, "folder");
    const entry = work[through];
    expect(await findProgram("git", await work.options([entry]))).toBeNull();
    const plan = await planStart(
      "git",
      [],
      await work.options([entry, work.plain]),
    );
    expect(plan.env.PATH).toBe(work.plain);
    expect(runPlan(plan).status).toBe(0);
    expect(markerLines(work.plainMarker).length).toBe(1);
    expect(markerLines(work.binMarker)).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "a node_modules/.bin between the start folder and the top of its repository does not count, also as a link that leads outside",
  async () => {
    const work = aboveScene();
    writeDotGit(work.repository, "folder");
    const inRepository = join(work.repository, "node_modules");
    const linkedBin = join(inRepository, ".bin");
    const target = join(work.outside, "target");
    mkdirSync(inRepository);
    writeFake(target, "git", work.binMarker);
    symlinkSync(target, linkedBin);
    const plan = await planStart(
      "git",
      [],
      await work.options([linkedBin, target, work.plain]),
    );
    expect(plan.env.PATH).toBe(work.plain);
    expect(plan.argv[1]).toBe(realpathSync.native(join(work.plain, "git")));
  },
);

test.skipIf(process.platform === "win32")(
  "a link in an outside folder to a file that lies in a node_modules/.bin above is not started",
  async () => {
    const work = aboveScene();
    const linked = join(work.outside, "linked");
    mkdirSync(linked);
    symlinkSync(join(work.bin, "git"), join(linked, "git"));
    expect(await findProgram("git", await work.options([linked]))).toBeNull();
  },
);

test.skipIf(process.platform === "win32")(
  "a global installation starts: an outside folder's own link to a file in a node_modules above",
  async () => {
    const work = aboveScene();
    const marker = join(work.above, "started-global-git.txt");
    const installed = writeFake(
      join(work.above, "node_modules", "package"),
      "git",
      marker,
    );
    const global = join(work.outside, "global");
    mkdirSync(global);
    symlinkSync(installed, join(global, "git"));
    const plan = await planStart(
      "git",
      [],
      await work.options([work.bin, global]),
    );
    expect(plan.env.PATH).toBe(global);
    expect(plan.argv[1]).toBe(realpathSync.native(installed));
    expect(runPlan(plan).status).toBe(0);
    expect(markerLines(marker).length).toBe(1);
    expect(markerLines(work.binMarker)).toEqual([]);
  },
);

/** A project below `above` with a start folder in it, and a good git in a
 * folder that stands later on PATH. */
function linkScene() {
  const above = tempDir("otrk18-way-");
  const project = join(above, "project");
  const start = join(project, "app");
  const elsewhere = join(above, "elsewhere");
  const good = join(above, "good");
  const goodMarker = join(above, "started-good-git.txt");
  const refusedMarker = join(above, "started-refused-git.txt");
  mkdirSync(start, { recursive: true });
  mkdirSync(elsewhere);
  writeDotGit(project, "folder");
  writeFake(good, "git", goodMarker);
  const target = writeFake(join(above, "package"), "git", refusedMarker);
  return { above, project, start, elsewhere, good, target, refusedMarker };
}

const ON_THE_WAY = [
  {
    title: "an entry of the start folder's node_modules/.bin",
    middle: ["project", "app", "node_modules", ".bin"],
  },
  {
    title: "an entry of a node_modules/.bin above",
    middle: ["node_modules", ".bin"],
  },
  { title: "a folder in the project", middle: ["project", "tools"] },
] as const;

test.skipIf(process.platform === "win32").each(ON_THE_WAY)(
  "with a project, a link that leads through $title is not started, the next git on PATH is",
  async ({ middle }) => {
    const work = linkScene();
    const folder = join(work.above, ...middle);
    mkdirSync(folder, { recursive: true });
    symlinkSync(work.target, join(folder, "git"));
    symlinkSync(join(folder, "git"), join(work.elsewhere, "git"));
    const options = {
      project: await startRuleProject(work.start, join(work.above, "no-home")),
      startFolder: work.start,
      env: { PATH: pathWith([work.elsewhere, work.good]) },
    };
    expect(await findProgram("git", options)).toBe(join(work.good, "git"));
    expect(runPlan(await planStart("git", [], options)).status).toBe(0);
    expect(markerLines(work.refusedMarker)).toEqual([]);
  },
);

type LinkScene = ReturnType<typeof linkScene>;

/** A link to a folder; a junction needs no special right on Windows. */
function linkFolder(target: string, link: string): void {
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, "junction");
}

/** Routes through a linked folder. Each returns the PATH folder that must not
 * count; the program behind it lies outside the project. */
const LINKED_FOLDERS = [
  {
    title: "a linked folder in the project (project/tools -> ../package)",
    set: (work: LinkScene) => {
      linkFolder(dirname(work.target), join(work.project, "tools"));
      symlinkSync(
        join(work.project, "tools", "git"),
        join(work.elsewhere, "git"),
      );
      return work.elsewhere;
    },
  },
  {
    title: "a linked package folder in the project's node_modules",
    set: (work: LinkScene) => {
      const linked = join(work.project, "node_modules", "pkg");
      linkFolder(dirname(work.target), linked);
      symlinkSync(join(linked, "git"), join(work.elsewhere, "git"));
      return work.elsewhere;
    },
  },
  {
    title: "project/tools itself on PATH",
    set: (work: LinkScene) => {
      linkFolder(dirname(work.target), join(work.project, "tools"));
      return join(work.project, "tools");
    },
  },
  {
    title: "a target with .. after a linked folder",
    set: (work: LinkScene) => {
      mkdirSync(join(work.project, "tools"));
      symlinkSync(work.target, join(work.project, "tools", "git"));
      linkFolder(work.start, join(work.elsewhere, "dirlink"));
      // Not join(): it would remove the ".." as text.
      symlinkSync("dirlink/../tools/git", join(work.elsewhere, "git"));
      return work.elsewhere;
    },
  },
] as const;

test.skipIf(process.platform === "win32").each(LINKED_FOLDERS)(
  "$title does not start, the next git on PATH does",
  async ({ set }) => {
    const work = linkScene();
    const first = set(work);
    const options = {
      project: await startRuleProject(work.start, join(work.above, "no-home")),
      startFolder: work.start,
      env: { PATH: pathWith([first, work.good]) },
    };
    // The route resolves: the program is there, and is refused all the same.
    expect(existsSync(join(first, "git"))).toBe(true);
    expect(await findProgram("git", options)).toBe(join(work.good, "git"));
    expect(runPlan(await planStart("git", [], options)).status).toBe(0);
    expect(markerLines(work.refusedMarker)).toEqual([]);
  },
);

// /tmp and /var are links on macOS.
test.skipIf(process.platform === "win32")(
  "links of the system on the way, as /tmp on macOS, are no reason to refuse",
  async () => {
    const above = mkdtempSync("/tmp/otrk18-tmp-");
    created.push(above);
    const marker = join(above, "started-program.txt");
    const installed = writeFake(join(above, "lib"), "cli", marker);
    const bin = join(above, "bin");
    mkdirSync(bin);
    symlinkSync(installed, join(bin, "opum-tasks"));
    const work = linkScene();
    const plan = await planStart("opum-tasks", [], {
      project: await startRuleProject(work.start, join(work.above, "no-home")),
      startFolder: work.start,
      env: { PATH: bin },
    });
    expect(runPlan(plan).status).toBe(0);
    expect(markerLines(marker).length).toBe(1);
  },
);

/** How installers lay out a program: the file that runs, the links to it (each
 * relative, from the PATH folder onwards) and the folder that stands on PATH. */
const INSTALLATIONS = [
  {
    title: "a global npm link",
    onPath: "prefix/bin",
    file: "prefix/lib/node_modules/@opum-ai/tasks/bin/cli",
    links: [
      ["prefix/bin/opum-tasks", "../lib/node_modules/@opum-ai/tasks/bin/cli"],
    ],
  },
  {
    title: "nvm below home",
    onPath: "home/.nvm/versions/node/v22.0.0/bin",
    file: "home/.nvm/versions/node/v22.0.0/lib/node_modules/@opum-ai/tasks/bin/cli",
    links: [
      [
        "home/.nvm/versions/node/v22.0.0/bin/opum-tasks",
        "../lib/node_modules/@opum-ai/tasks/bin/cli",
      ],
    ],
  },
  {
    title: "Homebrew",
    onPath: "homebrew/bin",
    file: "homebrew/Cellar/opum-tasks/1.0.1/libexec/cli",
    links: [
      ["homebrew/bin/opum-tasks", "../Cellar/opum-tasks/1.0.1/bin/opum-tasks"],
      ["homebrew/Cellar/opum-tasks/1.0.1/bin/opum-tasks", "../libexec/cli"],
    ],
  },
  {
    title: "Volta, a link to its one shim program",
    onPath: "home/.volta/bin",
    file: "home/.volta/bin/volta-shim",
    links: [["home/.volta/bin/opum-tasks", "volta-shim"]],
  },
] as const;

/** A project below home, and `file` with the links to it, all below one folder. */
function installScene(
  file: string,
  links: readonly (readonly [string, string])[],
) {
  const above = tempDir("otrk18-install-");
  const project = join(above, "home", "work", "project");
  const marker = join(above, "started-program.txt");
  mkdirSync(project, { recursive: true });
  writeDotGit(project, "folder");
  writeFake(dirname(join(above, file)), basename(file), marker);
  for (const [link, to] of links) {
    mkdirSync(dirname(join(above, link)), { recursive: true });
    symlinkSync(to, join(above, link));
  }
  const options = async (onPath: string): Promise<StartOptions> => ({
    project: await startRuleProject(project, join(above, "home")),
    startFolder: project,
    env: { PATH: join(above, onPath) },
  });
  return { above, project, marker, options };
}

test.skipIf(process.platform === "win32").each(INSTALLATIONS)(
  "with a project, $title starts",
  async ({ onPath, file, links }) => {
    const work = installScene(file, links);
    const options = await work.options(onPath);
    expect(options.project).not.toBeNull();
    const plan = await planStart("opum-tasks", [], options);
    expect(runPlan(plan).status).toBe(0);
    expect(markerLines(work.marker).length).toBe(1);
  },
);

// pnpm writes a shell script into its global folder, not a link.
test.skipIf(process.platform === "win32")(
  "with a project, a pnpm global installation starts",
  async () => {
    const work = installScene("home/pnpm/global/5/node_modules/cli", []);
    const script = join(work.above, "home", "pnpm", "opum-tasks");
    writeFileSync(
      script,
      `#!/bin/sh\nexec "${process.execPath}" "\${0%/*}/global/5/node_modules/cli" "$@"\n`,
    );
    chmodSync(script, 0o755);
    const plan = await planStart(
      "opum-tasks",
      [],
      await work.options("home/pnpm"),
    );
    expect(plan.argv[0]).toBe(script);
    expect(runPlan(plan).status).toBe(0);
    expect(markerLines(work.marker).length).toBe(1);
  },
);

test.skipIf(process.platform === "win32")(
  "a global package that npm link points at the checkout is not started",
  async () => {
    const work = installScene("home/work/project/bin/cli", [
      [
        "prefix/lib/node_modules/@opum-ai/tasks",
        "../../../../home/work/project",
      ],
      ["prefix/bin/opum-tasks", "../lib/node_modules/@opum-ai/tasks/bin/cli"],
    ]);
    // The links resolve: the program is there, and is refused all the same.
    expect(existsSync(join(work.above, "prefix/bin/opum-tasks"))).toBe(true);
    expect(
      await findProgram("opum-tasks", await work.options("prefix/bin")),
    ).toBeNull();
  },
);

test.skipIf(process.platform === "win32" || !diskIgnoresCase())(
  "another spelling in upper or lower case of a node_modules/.bin above is that folder (skipped when the disk tells case apart)",
  async () => {
    const work = aboveScene();
    const shouting = join(work.above, "NODE_MODULES", ".BIN");
    expect(await findProgram("git", await work.options([shouting]))).toBeNull();
  },
);
