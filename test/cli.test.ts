import { expect, test } from "vitest";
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
  const code = await main(argv, sink.io, {
    currentRelease: async () => ({
      tag: null,
      tagVersion: null,
      commit: null,
      taggedAt: null,
      packageVersion: "0.1.0",
      candidate: null,
      packageVersionUnreadable: false,
    }),
    decisions: async () => ({
      decisions: [],
      openQuestions: [],
      toDos: [],
    }),
    planner: async () => ({ milestones: [] }),
    ...deps,
  });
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
    await readFile(join(import.meta.dirname, "..", "package.json"), "utf8"),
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
    rootIsDirectory: async () => true,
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

test("--json prints the release alongside the models", async () => {
  const { code, out } = await run(["--json"], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
    currentRelease: async () => ({
      tag: "v0.1.0",
      tagVersion: "0.1.0",
      commit: "abc1234",
      taggedAt: "2026-12-01T00:00:00+00:00",
      packageVersion: "0.2.0",
      candidate: "0.2.0",
      packageVersionUnreadable: false,
    }),
  });
  expect(code).toBe(0);
  const model = JSON.parse(out[0] ?? "{}") as {
    release: { tag: string; candidate: string };
  };
  expect(model.release.tag).toBe("v0.1.0");
  expect(model.release.candidate).toBe("0.2.0");
});

test("a failed repository-name read prints one line and exits 1 (OTRK-7 item 3)", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => {
      const error = new Error(
        "EISDIR: illegal operation on a directory, read",
      ) as NodeJS.ErrnoException;
      error.code = "EISDIR";
      throw error;
    },
  });
  expect(code).toBe(1);
  expect(err).toHaveLength(1);
  expect(err[0]).toContain("could not read the repository name");
  expect(err[0]).toContain("EISDIR");
  expect(err[0]).not.toContain("    at ");
});

test("--json prints the decisions families alongside the models", async () => {
  const { code, out } = await run(["--json"], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1", status: "Paused" })]),
    repositoryName: async () => "opum-tracker",
    decisions: async () => ({
      decisions: [
        {
          id: "DEC-1",
          title: "Adopt A",
          outcome: "A.",
          status: "accepted",
        },
      ],
      openQuestions: [],
      toDos: [
        {
          id: "OTRK-1",
          title: "Task OTRK-1",
          status: "Paused",
          priority: null,
          type: null,
        },
      ],
    }),
  });
  expect(code).toBe(0);
  const model = JSON.parse(out[0] ?? "{}") as {
    decisions: { decisions: { id: string }[]; toDos: { id: string }[] };
  };
  expect(model.decisions.decisions[0]?.id).toBe("DEC-1");
  expect(model.decisions.toDos[0]?.id).toBe("OTRK-1");
});

test("--json prints the Planner milestones", async () => {
  const { code, out } = await run(["--json"], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1", status: "Done" })]),
    repositoryName: async () => "opum-tracker",
    planner: async () => ({
      milestones: [
        {
          id: "M-1",
          title: "First",
          status: "open",
          description: null,
          tasks: [
            {
              id: "OTRK-1",
              title: "Task OTRK-1",
              status: "Done",
              missing: false,
            },
          ],
        },
      ],
    }),
  });
  expect(code).toBe(0);
  const model = JSON.parse(out[0] ?? "{}") as {
    planner: { milestones: { id: string; tasks: { id: string }[] }[] };
  };
  expect(model.planner.milestones[0]?.id).toBe("M-1");
  expect(model.planner.milestones[0]?.tasks[0]?.id).toBe("OTRK-1");
});

test("a failed planner read prints one line and exits 1", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
    planner: async () => {
      throw new TrackerRecordError(
        "/repo/.quest/planning.json",
        "planning.json milestones[0] does not match the known milestone schema",
      );
    },
  });
  expect(code).toBe(1);
  expect(err).toHaveLength(1);
  expect(err[0]).toContain("could not read the planner");
  expect(err[0]).toContain("/repo/.quest/planning.json");
  expect(err[0]).not.toContain("    at ");
});

test("a failed decisions read prints one line and exits 1", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
    decisions: async () => {
      throw new TrackerRecordError(
        "/repo/.quest/planning.json",
        "planning.json is not valid JSON",
      );
    },
  });
  expect(code).toBe(1);
  expect(err).toHaveLength(1);
  expect(err[0]).toContain("could not read the decisions");
  expect(err[0]).toContain("/repo/.quest/planning.json");
  expect(err[0]).not.toContain("    at ");
});

test("a failed release read prints one line and exits 1", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
    currentRelease: async () => {
      const error = new Error(
        "EACCES: permission denied",
      ) as NodeJS.ErrnoException;
      error.code = "EACCES";
      throw error;
    },
  });
  expect(code).toBe(1);
  expect(err).toHaveLength(1);
  expect(err[0]).toContain("could not read the current release");
  expect(err[0]).toContain("EACCES");
  expect(err[0]).not.toContain("    at ");
});

test("serving returns null (keep the process alive) and prints the URL", async () => {
  let started = false;
  const { code, out } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
    start: () => {
      started = true;
      return {
        url: new URL("http://127.0.0.1:1234/"),
        port: 1234,
        stop: () => {},
      };
    },
  });
  expect(code).toBeNull();
  expect(started).toBe(true);
  expect(out.join("\n")).toContain("http://127.0.0.1:1234/");
});

test("a failed load exits 1 and names the file", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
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

test("a missing --root exits 1", async () => {
  const { code, err } = await run(["--root", "/definitely/not/a/directory"]);
  expect(code).toBe(1);
  expect(err.join("\n")).toContain("is not a directory");
});

test("--root with no value, or followed by a flag, is a usage error", async () => {
  expect((await run(["--root"])).code).toBe(2);
  expect((await run(["--root", "--json"])).code).toBe(2);
});

test("none prints a stderr note and still reports the model", async () => {
  const { code, err } = await run(["--json"], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => ({
      root: "/repo",
      kind: "none",
      dataDirectory: ".opum/tasks",
      records: [],
    }),
    repositoryName: async () => "opum-tracker",
  });
  expect(code).toBe(0);
  expect(err.join("\n")).toContain("no Opum Tasks data directory");
});

test("--port accepts only digits 0..65535", () => {
  for (const bad of ["abc", "1e3", "8080.5", "70000", "-1", "0x10"]) {
    expect(() => parseArgs(["--port", bad])).toThrow();
  }
  expect(parseArgs(["--port", "0"]).port).toBe(0);
  expect(parseArgs(["--port", "8080"]).port).toBe(8080);
});

test("a server start failure prints one line and exits 1", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => tracker([record({ id: "OTRK-1" })]),
    repositoryName: async () => "opum-tracker",
    start: () => {
      throw new Error("EADDRINUSE: address already in use");
    },
  });
  expect(code).toBe(1);
  expect(err).toHaveLength(1);
  expect(err[0]).toContain("could not start the server");
  expect(err[0]).toContain("EADDRINUSE");
  expect(err[0]).not.toContain("    at ");
});

test("the fail-closed line names the error class", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    load: async () => {
      throw new TrackerRecordError("/x.json", "bad");
    },
    repositoryName: async () => "opum-tracker",
  });
  expect(code).toBe(1);
  expect(err).toHaveLength(1);
  expect(err.join("\n")).toContain("TrackerRecordError");
});

test("main runs against the real malformed and unknown-version fixtures (AC12)", async () => {
  const malformed = await run([
    "--json",
    "--root",
    join(import.meta.dirname, "fixtures", "malformed"),
  ]);
  expect(malformed.code).toBe(1);
  expect(malformed.err.join("\n")).toContain("not valid JSON");

  const unknown = await run([
    "--json",
    "--root",
    join(import.meta.dirname, "fixtures", "unknown-version"),
  ]);
  expect(unknown.code).toBe(1);
  expect(unknown.err.join("\n")).toContain("schemaVersion 2");

  const unknownSchema = await run([
    "--json",
    "--root",
    join(import.meta.dirname, "fixtures", "unknown-schema"),
  ]);
  expect(unknownSchema.code).toBe(1);
  expect(unknownSchema.err.join("\n")).toContain(
    "is not on this tracker's $schema allow list (none known)",
  );
});
