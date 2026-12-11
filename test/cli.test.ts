import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { main, usage } from "../src/cli/main.ts";
import { VERSION } from "../src/version.ts";

interface Captured {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

function run(argv: readonly string[]): Captured {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(argv, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err };
}

test("VERSION matches package.json", async () => {
  const manifest = JSON.parse(
    await readFile(join(import.meta.dir, "..", "package.json"), "utf8"),
  ) as { version: string };
  expect(VERSION).toBe(manifest.version);
});

test("--version prints the version and exits 0", () => {
  const { code, out, err } = run(["--version"]);
  expect(code).toBe(0);
  expect(out).toEqual([VERSION]);
  expect(err).toEqual([]);
});

test("--help and no argument print usage and exit 0", () => {
  for (const argv of [["--help"], []]) {
    const { code, out } = run(argv);
    expect(code).toBe(0);
    expect(out).toEqual([usage]);
  }
});

test("an unknown command writes to stderr and exits 2", () => {
  const { code, out, err } = run(["bogus"]);
  expect(code).toBe(2);
  expect(out).toEqual([]);
  expect(err[0]).toContain('unknown command "bogus"');
});
