import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { LoadedRecord } from "../src/application/load-tracker.ts";
import { TrackerRecordError } from "../src/adapters/records/codec.ts";
import { main, parseArgs, usage } from "../src/cli/main.ts";
import { VERSION } from "../src/version.ts";
import { record } from "./helpers/records.ts";

interface Captured {
  readonly code: number | null;
  readonly out: string[];
  readonly err: string[];
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    captured: { out, err },
    io: {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
    },
  };
}

async function run(
  argv: readonly string[],
  deps: Parameters<typeof main>[2] = {},
): Promise<Captured> {
  const sink = io();
  const code = await main(argv, sink.io, deps);
  return { code, out: sink.captured.out, err: sink.captured.err };
}

function tracker(records: readonly LoadedRecord[]) {
  return {
    root: "/repo",
    kind: "legacy" as const,
    dataDirectory: ".quest",
    records,
  };
}

test("VERSION matches package.json", async () => {
  const manifest = JSON.parse(
    await readFile(join(import.meta.dir, "..", "package.json"), "utf8"),
  ) as { version: string };
  expect(VERSION).toBe(manifest.version);
});

test("--version prints the version and exits 0", async () => {
  const { code, out, err } = await run(["--version"]);
  expect(code).toBe(0);
  expect(out).toEqual([VERSION]);
  expect(err).toEqual([]);
});

test("--help prints usage and exits 0", async () => {
  const { code, out } = await run(["--help"]);
  expect(code).toBe(0);
  expect(out).toEqual([usage]);
});

test("an unknown argument writes to stderr and exits 2", async () => {
  const { code, out, err } = await run(["bogus"]);
  expect(code).toBe(2);
  expect(out).toEqual([]);
  expect(err[0]).toContain('unknown argument "bogus"');
});

test("--port without a valid number is a usage error", async () => {
  expect(await run(["--port"]).then((r) => r.code)).toBe(2);
  expect(await run(["--port", "nope"]).then((r) => r.code)).toBe(2);
});

test("--json prints the models without serving", async () => {
  const { code, out } = await run(["--json"], {
    cwd: "/repo",
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
  });
  expect(code).toBe(0);
  const model = JSON.parse(out[0] ?? "{}") as {
    repository: string;
    overview: { counts: { total: number } };
    issues: { id: string }[];
  };
  expect(model.repository).toBe("opum-tracker");
  expect(model.overview.counts.total).toBe(1);
  expect(model.issues[0]?.id).toBe("OTRK-1");
});

test("serving returns null (keep the process alive) and prints the URL", async () => {
  let started = false;
  const { code, out } = await run([], {
    cwd: "/repo",
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
    start: () => {
      started = true;
      return { url: new URL("http://127.0.0.1:1234/") };
    },
  });
  expect(code).toBeNull();
  expect(started).toBe(true);
  expect(out.join("\n")).toContain("http://127.0.0.1:1234/");
});

test("a failed load exits 1 and names the file", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    load: async () => {
      throw new TrackerRecordError(
        "/repo/.quest/tasks/X.json",
        "unknown task record schema version 2",
      );
    },
    repositoryName: async () => "opum-tracker",
  });
  expect(code).toBe(1);
  expect(err.join("\n")).toContain("/repo/.quest/tasks/X.json");
  expect(err.join("\n")).toContain("unknown task record schema version 2");
});

test("parseArgs accepts the root and port flags", () => {
  expect(parseArgs(["--root", "/tmp/x", "--port", "8080", "--json"])).toEqual({
    mode: "serve",
    json: true,
    root: "/tmp/x",
    port: 8080,
  });
});
