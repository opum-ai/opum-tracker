// OTRK-18: the root of a disk counts as a project like any other folder, and the
// started program sees exactly one PATH. Nothing is written in a root. This file
// runs on all three systems (the CI start-file job runs it too).
import { afterAll, expect, test } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, parse } from "node:path";

import {
  findProgram,
  isInside,
  planStart,
  projectFolder,
  startRefusal,
} from "../src/data/start-program.ts";

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "otrk18-root-")));
  created.push(dir);
  return dir;
}

/** A folder holding a `git` the lookup of this system finds. */
function folderWithGit(): { folder: string; git: string } {
  const folder = join(tempDir(), "bin");
  const git = join(folder, process.platform === "win32" ? "git.EXE" : "git");
  mkdirSync(folder);
  writeFileSync(git, "");
  chmodSync(git, 0o755);
  return { folder, git };
}

test.each([
  ["D:\\bin", "D:\\", "win32", true],
  ["D:\\node_modules\\.bin", "D:\\", "win32", true],
  ["D:\\", "D:\\", "win32", true],
  ["d:\\BIN", "D:\\", "win32", true],
  ["C:\\bin", "D:\\", "win32", false],
  ["\\\\server\\share\\bin", "\\\\server\\share\\", "win32", true],
  ["D:\\a\\b", "D:\\a", "win32", true],
  ["D:\\ab", "D:\\a", "win32", false],
  ["/usr/bin", "/", "linux", true],
  ["/", "/", "linux", true],
  ["/a/b", "/a", "linux", true],
  ["/ab", "/a", "linux", false],
  ["/A/b", "/a", "linux", false],
  ["/a", "/a/b", "linux", false],
] as const)("is %s inside %s (%s): %s", (path, folder, platform, inside) => {
  expect(isInside(path, folder, platform)).toBe(inside);
});

test("with the root of the disk as project, no program on that disk starts", () => {
  const { folder, git } = folderWithGit();
  const env = { PATH: folder };
  const elsewhere = tempDir();
  // Positive control: the same program starts for a project that does not hold it.
  expect(
    findProgram("git", { project: elsewhere, startFolder: elsewhere, env }),
  ).toBe(git);
  expect(
    findProgram("git", {
      project: parse(folder).root,
      startFolder: elsewhere,
      env,
    }),
  ).toBeNull();
});

test("started in the root of the disk, no program starts and the message says why", () => {
  const { folder } = folderWithGit();
  const root = parse(folder).root;
  // Also with a project that does not hold the program, as on a second disk.
  for (const project of [projectFolder(root), tempDir()]) {
    const options = { project, startFolder: root, env: { PATH: folder } };
    expect(findProgram("git", options)).toBeNull();
    let thrown: unknown;
    try {
      planStart("git", [], options);
    } catch (error) {
      thrown = error;
    }
    expect(startRefusal(thrown)).toContain("the root of a disk");
    expect(startRefusal(thrown)).toContain("Nothing was started");
  }
});

test("every spelling of PATH is cleaned or removed: the started program sees one", () => {
  const { folder } = folderWithGit();
  const project = tempDir();
  const inProject = join(project, "bin");
  mkdirSync(inProject);
  const dirty = [inProject, folder].join(delimiter);
  for (const env of [
    { Path: dirty, PATH: dirty, path: inProject },
    { path: inProject, PATH: dirty },
    { Path: dirty },
  ]) {
    const plan = planStart("git", [], { project, startFolder: project, env });
    const seen = Object.entries(plan.env).filter(
      ([name]) => name.toLowerCase() === "path",
    );
    expect(seen.map(([, value]) => value)).toEqual([folder]);
  }
});
