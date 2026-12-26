import { afterAll, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

import { gitEnvironment } from "../src/data/git-environment.ts";
import { findProgram } from "../src/data/start-program.ts";
import { readRelease as readCurrentRelease } from "./helpers/release.ts";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

const REDIRECTING_GIT_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
];

/**
 * B2: the helpers must not inherit a hook's GIT_DIR/GIT_INDEX_FILE, or this
 * suite would init, commit and tag inside the REAL repository.
 */
function cleanEnvironment(
  extra: Record<string, string> = {},
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      REDIRECTING_GIT_VARIABLES.includes(name) ||
      name.startsWith("GIT_CONFIG_KEY_") ||
      name.startsWith("GIT_CONFIG_VALUE_")
    ) {
      continue;
    }
    environment[name] = value;
  }
  return { ...environment, ...extra };
}

function git(
  dir: string,
  args: readonly string[],
  env: Record<string, string> = {},
): void {
  const result = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: cleanEnvironment(env),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

async function newRepo(version = "0.1.0"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "otrk5-"));
  roots.push(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.test"]);
  git(dir, ["config", "user.name", "Test"]);
  await writeFile(
    join(dir, "package.json"),
    `${JSON.stringify({ name: "fixture", version }, null, 2)}\n`,
  );
  git(dir, ["add", "package.json"]);
  git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

/** An annotated tag with a chosen creation date, so ordering is deterministic. */
function tag(dir: string, name: string, at: string): void {
  git(dir, ["tag", "-a", name, "-m", name], { GIT_COMMITTER_DATE: at });
}

test("no tag is the valid empty state", async () => {
  const release = await readCurrentRelease(await newRepo());
  expect(release.tag).toBeNull();
  expect(release.tagVersion).toBeNull();
  expect(release.commit).toBeNull();
  expect(release.candidate).toBeNull();
  expect(release.packageVersion).toBe("0.1.0");
});

function revParse(dir: string, ref: string): string {
  const result = spawnSync("git", ["-C", dir, "rev-parse", "--short", ref], {
    encoding: "utf8",
    env: cleanEnvironment(),
  });
  if (result.status !== 0) {
    throw new Error(`git rev-parse ${ref} failed`);
  }
  return result.stdout.trim();
}

test("the child environment strips config and index redirection (B1/B2)", () => {
  const environment = gitEnvironment({
    PATH: "/bin",
    GIT_INDEX_FILE: "/elsewhere/index",
    GIT_OBJECT_DIRECTORY: "/elsewhere/objects",
    GIT_ALTERNATE_OBJECT_DIRECTORIES: "/elsewhere/alt",
    GIT_NAMESPACE: "ns",
    GIT_COMMON_DIR: "/elsewhere",
    GIT_PREFIX: "sub/",
    GIT_CEILING_DIRECTORIES: "/elsewhere",
    GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
    GIT_CONFIG_PARAMETERS: "'x.y=z'",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "x.y",
    GIT_CONFIG_VALUE_0: "z",
  });
  for (const name of [
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
    "GIT_CEILING_DIRECTORIES",
    "GIT_DISCOVERY_ACROSS_FILESYSTEM",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_VALUE_0",
  ]) {
    expect(environment[name]).toBeUndefined();
  }
  expect(environment.PATH).toBe("/bin");
  expect(environment.GIT_NO_LAZY_FETCH).toBe("1");
  expect(environment.GIT_TERMINAL_PROMPT).toBe("0");
});

test("an inherited GIT_DIR/GIT_WORK_TREE cannot redirect the tag read (B1)", async () => {
  const dir = await newRepo();
  tag(dir, "v0.1.0", "2026-12-01T00:00:00Z");
  const other = await newRepo();
  tag(other, "v9.9.9", "2026-12-01T00:00:00Z");

  const previousDirectory = process.env.GIT_DIR;
  const previousWorkTree = process.env.GIT_WORK_TREE;
  process.env.GIT_DIR = join(other, ".git");
  process.env.GIT_WORK_TREE = dir;
  try {
    const release = await readCurrentRelease(dir, { warn: () => {} });
    // The positive control: without the strip this reads v9.9.9.
    expect(release.tag).toBe("v0.1.0");
    expect(release.tag).not.toBe("v9.9.9");
  } finally {
    if (previousDirectory === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = previousDirectory;
    if (previousWorkTree === undefined) delete process.env.GIT_WORK_TREE;
    else process.env.GIT_WORK_TREE = previousWorkTree;
  }
});

test("one tag defines the release, with its commit and date", async () => {
  const dir = await newRepo();
  tag(dir, "v0.1.0", "2026-12-01T00:00:00Z");
  const release = await readCurrentRelease(dir);
  expect(release.tag).toBe("v0.1.0");
  expect(release.tagVersion).toBe("0.1.0");
  // B1/AC1: EQUALITY with the tagged commit, not the tag object's SHA.
  expect(release.commit).toBe(revParse(dir, "refs/tags/v0.1.0^{commit}"));
  expect(release.commit).toBe(revParse(dir, "HEAD"));
  expect(release.commit).not.toBe(revParse(dir, "refs/tags/v0.1.0"));
  expect(release.taggedAt).toContain("2026-12-01");
  expect(release.candidate).toBeNull();
});

test("a lightweight tag reports the commit too", async () => {
  const dir = await newRepo();
  git(dir, ["tag", "v0.1.0"]);
  const release = await readCurrentRelease(dir);
  expect(release.tag).toBe("v0.1.0");
  expect(release.commit).toBe(revParse(dir, "refs/tags/v0.1.0^{commit}"));
  expect(release.commit).toBe(revParse(dir, "HEAD"));
});

test("several tags: the newest by creation date wins, not the highest semver", async () => {
  const dir = await newRepo();
  tag(dir, "v9.0.0", "2026-11-01T00:00:00Z");
  tag(dir, "v0.2.0", "2026-12-05T00:00:00Z");
  const release = await readCurrentRelease(dir);
  expect(release.tag).toBe("v0.2.0");
  expect(release.tagVersion).toBe("0.2.0");
});

test("a differing package.json version is shown as the candidate", async () => {
  const dir = await newRepo("0.1.0");
  tag(dir, "v0.1.0", "2026-12-01T00:00:00Z");
  await writeFile(
    join(dir, "package.json"),
    `${JSON.stringify({ name: "fixture", version: "0.2.0" }, null, 2)}\n`,
  );
  const release = await readCurrentRelease(dir);
  expect(release.packageVersion).toBe("0.2.0");
  expect(release.candidate).toBe("0.2.0");
});

test("a tag without a leading v still yields its version", async () => {
  const dir = await newRepo("1.2.3");
  tag(dir, "1.2.3", "2026-12-01T00:00:00Z");
  const release = await readCurrentRelease(dir);
  expect(release.tagVersion).toBe("1.2.3");
  expect(release.candidate).toBeNull();
});

test("a missing package.json leaves the version null", async () => {
  const dir = await newRepo();
  tag(dir, "v0.1.0", "2026-12-01T00:00:00Z");
  await rm(join(dir, "package.json"));
  const release = await readCurrentRelease(dir);
  expect(release.tag).toBe("v0.1.0");
  expect(release.packageVersion).toBeNull();
  expect(release.packageVersionUnreadable).toBe(false);
  expect(release.candidate).toBeNull();
});

test("an unreadable package.json degrades the field and warns (N6)", async () => {
  const dir = await newRepo();
  tag(dir, "v0.1.0", "2026-12-01T00:00:00Z");
  await rm(join(dir, "package.json"));
  // A directory at package.json is a deterministic EISDIR, even as root.
  await mkdir(join(dir, "package.json"));
  const warnings: string[] = [];
  const release = await readCurrentRelease(dir, {
    warn: (line) => warnings.push(line),
  });
  expect(release.tag).toBe("v0.1.0");
  expect(release.packageVersion).toBeNull();
  expect(release.packageVersionUnreadable).toBe(true);
  expect(release.candidate).toBeNull();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("package.json");
  expect(warnings[0]).toContain("unreadable");
  expect(warnings[0]).not.toContain("\n");
});

test("a directory that is not a git repository warns instead of silently saying no release (N1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "otrk5-plain-"));
  roots.push(dir);
  const warnings: string[] = [];
  const release = await readCurrentRelease(dir, {
    warn: (line) => warnings.push(line),
  });
  expect(release.tag).toBeNull();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("git");
  expect(warnings[0]).toContain("no release recorded");
  expect(warnings[0]).not.toContain("\n");
});

test("a subdirectory of a repository does not read its parent's tags (N2)", async () => {
  const dir = await newRepo();
  tag(dir, "v9.9.9", "2026-12-01T00:00:00Z");
  const subdirectory = join(dir, "sub");
  await mkdir(subdirectory);
  const warnings: string[] = [];
  const release = await readCurrentRelease(subdirectory, {
    warn: (line) => warnings.push(line),
  });
  expect(release.tag).toBeNull();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("not the root of a git repository");
});

/** The real git's directory on this PATH, for the next test's positive control. */
function realGitDirectory(): string {
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    if (entry === "" || !isAbsolute(entry)) continue;
    const candidate = join(entry, "git");
    if (existsSync(candidate) && statSync(candidate).isFile()) return entry;
  }
  throw new Error("the release tests need a real git on PATH");
}

test("the release is read with the git of PATH, never with one in the current folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "otrk-find-git-"));
  roots.push(root);
  git(root, ["init", "-q"]);
  await writeFile(join(root, "git"), "#!/bin/sh\ntouch started\n");
  await chmod(join(root, "git"), 0o755);
  const folder = realGitDirectory();
  const before = { cwd: process.cwd(), path: process.env.PATH };
  const warnings: string[] = [];
  const warn = (line: string) => warnings.push(line);
  process.chdir(root);
  try {
    process.env.PATH = `.::${folder}`;
    expect((await readCurrentRelease(root, { warn })).tag).toBeNull();
    expect(warnings).toEqual([]);
    expect(existsSync(join(root, "started"))).toBe(false);
    process.env.PATH = ".";
    expect((await readCurrentRelease(root, { warn })).tag).toBeNull();
    expect(warnings).toEqual([
      "Warning: could not run git; showing no release recorded.",
    ]);
  } finally {
    process.chdir(before.cwd);
    process.env.PATH = before.path;
  }
});

test("git's environment switches off the lookup in the current folder, under one spelling", () => {
  const environment = gitEnvironment({
    nodefaultcurrentdirectoryinexepath: "0",
    HOME: "/home/x",
  });
  expect(environment).toEqual({
    HOME: "/home/x",
    NoDefaultCurrentDirectoryInExePath: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  });
});

test("the release read never takes an optional lock, whatever was set", () => {
  expect(gitEnvironment({ GIT_OPTIONAL_LOCKS: "1" }).GIT_OPTIONAL_LOCKS).toBe(
    "0",
  );
});

function sourceFiles(directory: string): readonly string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(path);
    }
  };
  walk(directory);
  return found;
}

test("only the runner spawns programs, and only data/start-program.ts plans one", () => {
  const starts =
    /\b(?:spawnSync|spawn|execFile|execSync|fork)\s*\(|from "node:child_process"/g;
  const plans = /export (?:async )?function (?:planStart|findProgram)/g;
  const src = join(import.meta.dirname, "..", "src");
  const spawning: string[] = [];
  const planning: string[] = [];
  let read = 0;
  for (const file of sourceFiles(src)) {
    read += 1;
    const label = file.replaceAll("\\", "/").slice(src.length + 1);
    const text = readFileSync(file, "utf8");
    if (text.match(starts) !== null) spawning.push(label);
    if (text.match(plans) !== null) planning.push(label);
  }
  expect(read).toBeGreaterThan(5);
  expect([...new Set(spawning)]).toEqual(["data/run-command.ts"]);
  expect([...new Set(planning)]).toEqual(["data/start-program.ts"]);
});

test("git is found by the tracker's start rule: PATH folders only, outside the project", async () => {
  const here = process.cwd();
  expect(await findProgram("git", { project: here, startFolder: here })).toBe(
    join(realGitDirectory(), "git"),
  );
});
