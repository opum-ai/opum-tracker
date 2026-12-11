import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readCurrentRelease } from "../src/application/current-release.ts";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

function git(
  dir: string,
  args: readonly string[],
  env: Record<string, string> = {},
): void {
  const result = Bun.spawnSync(["git", "-C", dir, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr.toString()}`,
    );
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
  const result = Bun.spawnSync(
    ["git", "-C", dir, "rev-parse", "--short", ref],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (result.exitCode !== 0) {
    throw new Error(`git rev-parse ${ref} failed`);
  }
  return result.stdout.toString().trim();
}

test("one tag defines the release, with its commit and date", async () => {
  const dir = await newRepo();
  tag(dir, "v0.1.0", "2026-12-01T00:00:00Z");
  const release = await readCurrentRelease(dir);
  expect(release.tag).toBe("v0.1.0");
  expect(release.tagVersion).toBe("0.1.0");
  // AC1: the TAGGED COMMIT's short SHA, not the annotated tag object's.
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
  expect(release.candidate).toBeNull();
});
