import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(
  import.meta.dir,
  "..",
  "scripts",
  "check-registry-config.sh",
);

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function emptyRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "otrk2-registry-"));
  roots.push(root);
  return root;
}

function run(root: string): number {
  const result = Bun.spawnSync(["bash", script, root], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return result.exitCode ?? -1;
}

test("a clean tree passes", async () => {
  expect(run(await emptyRoot())).toBe(0);
});

test("a committed .npmrc is refused", async () => {
  const root = await emptyRoot();
  await writeFile(join(root, ".npmrc"), "registry=https://example.test/");
  expect(run(root)).toBe(1);
});

test("a committed bunfig.toml is refused", async () => {
  const root = await emptyRoot();
  await writeFile(
    join(root, "bunfig.toml"),
    '[install]\nregistry = "https://example.test/"\n',
  );
  expect(run(root)).toBe(1);
});

test("a nested sub/.npmrc is refused (N6)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, "sub"), { recursive: true });
  await writeFile(
    join(root, "sub", ".npmrc"),
    "registry=https://example.test/",
  );
  expect(run(root)).toBe(1);
});

test("node_modules is skipped (N6)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, "node_modules"), { recursive: true });
  await writeFile(
    join(root, "node_modules", ".npmrc"),
    "registry=https://example.test/",
  );
  expect(run(root)).toBe(0);
});

test(".git is skipped (N6)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".git"), { recursive: true });
  await writeFile(
    join(root, ".git", ".npmrc"),
    "registry=https://example.test/",
  );
  expect(run(root)).toBe(0);
});
