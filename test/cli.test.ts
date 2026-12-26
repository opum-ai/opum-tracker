import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { main, parseArgs, usage } from "../src/cli/main.ts";
import type { ReadResult } from "../src/data/read-once.ts";
import type { Answers, TaskRow } from "../src/model/records.ts";
import { VERSION } from "../src/version.ts";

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
    releaseFrom: async () => RELEASE,
    ...deps,
  });
  return { code, out: sink.captured.out, err: sink.captured.err };
}

/** One round of answers. */
function round(
  answers: Partial<Answers>,
  kind: "legacy" | "none" = "legacy",
): () => Promise<ReadResult> {
  return async () => ({
    ok: true,
    root: "/repo",
    kind,
    dataDirectory: ".quest",
    answers: {
      tasks: [],
      ready: { ok: true, ids: [] },
      questions: [],
      decisions: [],
      milestones: [],
      drafts: [],
      ...answers,
    },
    tagOutput: "",
    warnings: [],
  });
}

function row(id: string, status = "To Do"): TaskRow {
  return {
    id,
    title: `Task ${id}`,
    status,
    labels: [],
    acceptanceCriteria: [],
    updatedAt: null,
    priority: null,
    type: null,
    assignees: null,
    ordinal: null,
    milestoneId: null,
    dependencies: [],
    path: `.quest/tasks/${id}.json`,
  };
}

const RELEASE = {
  tag: null,
  tagVersion: null,
  commit: null,
  taggedAt: null,
  packageVersion: "0.1.0",
  candidate: null,
  packageVersionUnreadable: false,
};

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
    read: round({ tasks: [row("OTRK-1")] }),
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
    read: round({ tasks: [row("OTRK-1")] }),
    repositoryName: async () => "opum-tracker",
    releaseFrom: async () => ({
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
    read: round({ tasks: [row("OTRK-1")] }),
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
    repositoryName: async () => "opum-tracker",
    read: round({
      tasks: [row("OTRK-1", "Paused")],
      decisions: [
        {
          id: "DEC-1",
          title: "Adopt A",
          outcome: "A.",
          status: "accepted",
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
    repositoryName: async () => "opum-tracker",
    read: round({
      tasks: [row("OTRK-1", "Done")],
      milestones: [
        { id: "M-1", title: "First", status: "open", taskIds: ["OTRK-1"] },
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

test("a failed read prints one line and exits 1, without serving", async () => {
  let started = false;
  const { code, out, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    read: async () => ({
      ok: false,
      sentence: "Opum Tasks reports an invalid record.",
    }),
    start: () => {
      started = true;
      throw new Error("not reached");
    },
  });
  expect(code).toBe(1);
  expect(started).toBe(false);
  expect(out).toEqual([]);
  expect(err).toEqual(["opum-tracker: Opum Tasks reports an invalid record."]);
});

test("a failed release read prints one line and exits 1", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    read: round({ tasks: [row("OTRK-1")] }),
    repositoryName: async () => "opum-tracker",
    releaseFrom: async () => {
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
    read: round({ tasks: [row("OTRK-1")] }),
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
    read: round({}, "none"),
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
    read: round({ tasks: [row("OTRK-1")] }),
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

test("a read that throws prints one line, never a stack trace", async () => {
  const { code, err } = await run([], {
    cwd: "/repo",
    rootIsDirectory: async () => true,
    read: async () => {
      throw new Error("spawn EMFILE");
    },
  });
  expect(code).toBe(1);
  expect(err).toEqual(["opum-tracker: spawn EMFILE"]);
});

// Windows does not let the current folder be deleted.
test.skipIf(process.platform === "win32").each([false, true])(
  "started in a folder that no longer exists (--root given: %s): one sentence, exit 1, nothing started",
  (withRoot) => {
    const top = mkdtempSync(join(tmpdir(), "otrk18-gone-"));
    try {
      const gone = join(top, "gone");
      const tools = join(top, "tools");
      const marker = join(top, "started.txt");
      mkdirSync(gone);
      mkdirSync(tools);
      writeFileSync(
        join(tools, "git"),
        `#!/bin/sh\necho ran >> "${marker}"\n`,
        { mode: 0o755 },
      );
      const args = [resolve("dist/bin/opum-tracker.js"), "--json"];
      if (withRoot) args.push("--root", top);
      // The child deletes its own folder, and the program inherits it.
      const script = `require("node:fs").rmdirSync(${JSON.stringify(gone)});
const run = require("node:child_process").spawnSync(process.execPath, ${JSON.stringify(args)}, { stdio: "inherit", timeout: 10000 });
process.exitCode = run.status ?? 2;`;
      const result = spawnSync(process.execPath, ["-e", script], {
        cwd: gone,
        encoding: "utf8",
        env: { PATH: tools, HOME: top },
        timeout: 20_000,
      });
      expect(result.stderr).toBe(
        "The current folder no longer exists. Change to another folder and try again.\n",
      );
      expect(result.stdout).toBe("");
      expect(result.status).toBe(1);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  },
);
