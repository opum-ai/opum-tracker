import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { readRepositoryName } from "../src/application/repository.ts";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function emptyRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "otrk3-name-"));
  roots.push(root);
  return root;
}

test("reads the declared name from workspace.toml (AC0)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest"), { recursive: true });
  await writeFile(
    join(root, ".quest", "workspace.toml"),
    'schemaVersion = 1\nname = "Opum Tracker"\n',
  );
  expect(await readRepositoryName(root, ".quest")).toBe("Opum Tracker");
});

test("falls back to the directory basename when workspace.toml is absent (AC0)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest"), { recursive: true });
  expect(await readRepositoryName(root, ".quest")).toBe(basename(root));
});

test("ignores a name after the first [table] header (N6)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest"), { recursive: true });
  await writeFile(
    join(root, ".quest", "workspace.toml"),
    'schemaVersion = 1\n[tasks]\nname = "Nested"\n',
  );
  expect(await readRepositoryName(root, ".quest")).toBe(basename(root));
});

test("reads a top-level name that precedes the tables (N6)", async () => {
  const root = await emptyRoot();
  await mkdir(join(root, ".quest"), { recursive: true });
  await writeFile(
    join(root, ".quest", "workspace.toml"),
    'name = "Top"\n[tasks]\ntypes = []\n',
  );
  expect(await readRepositoryName(root, ".quest")).toBe("Top");
});
