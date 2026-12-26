// OTRK-18, spec test 8 and "without a page": the two addresses under /api/, and
// following changes while somebody asks. The commands are a fake, so what is
// counted is what Tracker asks; the server and the timers are real.
import { afterEach, expect, test } from "vitest";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createLive, type Live } from "../src/data/live.ts";
import type { Answer, Runner } from "../src/data/run-command.ts";
import { handleApi } from "../src/server/api.ts";
import { type Server, startServer } from "../src/server/serve.ts";
import { pageData } from "./helpers/page-data.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const KINDS: Record<string, string> = {
  "taskList-1": "task.list",
  "readyList-1": "task.list",
  "questionList-1": "question.list",
  "decisionList-1": "decision.list",
  "milestoneList-1": "milestone.list",
  "draftList-1": "draft.list",
};

/** A project on disk, a fake of the commands and of the file times. */
function scene(
  options: {
    hang?: boolean;
    broken?: boolean;
    /** Every command for Opum Tasks ran into its time limit. */
    timesOut?: boolean;
    /** How many times faster the clock of the rules runs. */
    speed?: number;
    /** No command for Opum Tasks ever ends, also not when told to. */
    stuck?: boolean;
    /** Git, asked for the folder, doesn't answer: never, or at its limit. */
    git?: "hangs" | "times-out";
    lookAtPackage?: () => Promise<string>;
  } = {},
) {
  const speed = options.speed ?? 1;
  const root = mkdtempSync(join(tmpdir(), "otrk18-api-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, ".quest"));
  writeFileSync(join(root, ".quest", "workspace.toml"), 'name = "demo"\n');

  const asked: string[] = [];
  /** The signal each question for Opum Tasks was given. */
  const signals: Array<AbortSignal | undefined> = [];
  const outputs = {
    "topLevel-1": `${root}\n`,
    "branchList-1": "refs/heads/main a\n",
  };
  const runner: Runner = {
    ask: (question, signal) => {
      asked.push(question.id);
      const git = question.kind === "git";
      if (!git) signals.push(signal);
      const folder = question.id === "topLevel-1" ? options.git : undefined;
      if (folder === "times-out") return Promise.resolve({ kind: "timed-out" });
      if (!git && options.stuck === true) return new Promise<Answer>(() => {});
      if (folder === "hangs" || (!git && options.hang === true))
        return new Promise<Answer>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("ended")));
        });
      if (!git && options.timesOut === true)
        return Promise.resolve({ kind: "timed-out" });
      if (!git && options.broken === true)
        return Promise.resolve({ kind: "failed", exitCode: 6, stderr: "" });
      return Promise.resolve({
        kind: "ok",
        stdout: git
          ? (outputs[question.id as keyof typeof outputs] ?? "")
          : JSON.stringify({
              schemaVersion: 1,
              contractVersion: 1,
              kind: KINDS[question.id],
              data: [],
            }),
      });
    },
    stop: async () => {},
  };
  let looks = 0;
  let version = 1n;
  /** Looks that haven't returned; null while they return at once. */
  let held: Array<() => void> | null = null;
  /** While true, every look finds the files changed. */
  let restless = false;
  const live = createLive({
    startFolder: root,
    runner,
    env: { PATH: "" },
    ...(options.lookAtPackage === undefined
      ? {}
      : { lookAtPackage: options.lookAtPackage }),
    clock: {
      now: () => performance.now() * speed,
      wake: (afterMs, run) => {
        const timer = setTimeout(run, afterMs / speed);
        return () => clearTimeout(timer);
      },
    },
    readTimes: async () => {
      looks += 1;
      const waiting = held;
      if (waiting !== null)
        await new Promise<void>((done) => waiting.push(done));
      if (restless) version += 1n;
      return {
        entries: new Map([["a", { ns: version, size: 0n, file: 1n }]]),
        vanished: false,
      };
    },
  });
  cleanups.push(() => live.stop());
  return {
    root,
    live,
    asked,
    signals,
    outputs,
    looks: () => looks,
    change: () => {
      version += 1n;
    },
    hold: () => {
      held = [];
    },
    hanging: () => held?.length ?? 0,
    release: () => {
      const waiting = held ?? [];
      held = null;
      for (const done of waiting) done();
    },
    restless: () => {
      restless = true;
    },
    rounds: () => asked.filter((id) => id === "taskList-1").length,
  };
}

async function serve(live: Live): Promise<Server> {
  const server = await startServer({ data: pageData(), live });
  cleanups.push(() => server.stop(true));
  return server;
}

interface Reply {
  readonly status: number;
  readonly headers: Record<string, unknown>;
  readonly body: string;
}

const OWN = { "sec-fetch-site": "same-origin" };

function send(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<Reply> {
  return new Promise((done, fail) => {
    const sent = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers ?? OWN,
        agent: false,
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () =>
          done({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body,
          }),
        );
      },
    );
    sent.on("error", fail);
    sent.end();
  });
}

/** An open `/api/changes`: the numbers it has sent. */
function follow(port: number) {
  const numbers: number[] = [];
  const sent = request({
    host: "127.0.0.1",
    port,
    path: "/api/changes",
    headers: OWN,
    agent: false,
  });
  sent.on("response", (response) => {
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => {
      for (const match of chunk.matchAll(/data: (\d+)\n\n/g))
        numbers.push(Number(match[1]));
    });
  });
  sent.on("error", () => {});
  sent.end();
  const close = () => sent.destroy();
  cleanups.push(close);
  return { numbers, close };
}

async function until(what: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 20));
  }
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const PATHS = ["/api/view", "/api/changes"];

test("another port, another site and a request without the mark get nothing", async () => {
  const { live, asked } = scene();
  const server = await serve(live);
  const own = `127.0.0.1:${server.port}`;
  for (const path of PATHS) {
    for (const host of ["127.0.0.1:1", "evil.example", "127.0.0.1"]) {
      const reply = await send(server.port, path, {
        headers: { ...OWN, host },
      });
      expect(reply.status, `${path} for ${host}`).toBe(421);
    }
    for (const site of ["cross-site", "same-site", "none", "Same-Origin", ""]) {
      const reply = await send(server.port, path, {
        headers: { host: own, "sec-fetch-site": site },
      });
      expect(reply.status, `${path} from "${site}"`).toBe(403);
      expect(JSON.parse(reply.body)).toEqual({
        error: "Only Tracker's own page can use this address.",
      });
    }
    const unmarked = await send(server.port, path, { headers: { host: own } });
    expect(unmarked.status, `${path} without the mark`).toBe(403);
  }
  expect(asked).toEqual([]);
});

test("only GET; every other method is refused and starts nothing", async () => {
  const { live, asked, looks } = scene();
  const server = await serve(live);
  for (const path of PATHS) {
    for (const method of [
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
      "TRACE",
      "PROPFIND",
    ]) {
      const reply = await send(server.port, path, { method });
      expect(reply.status, `${method} ${path}`).toBe(405);
      expect(reply.headers.allow).toBe("GET");
      expect(JSON.parse(reply.body)).toEqual({
        error: "This address only answers GET.",
      });
    }
    // A HEAD answer has no body, so only its status can be looked at.
    const head = await send(server.port, path, { method: "HEAD" });
    expect(head.status).toBe(405);
    expect(head.headers.allow).toBe("GET");
  }
  expect(asked).toEqual([]);
  expect(looks()).toBe(0);
});

test("any other address under /api, with any id, is a plain error", async () => {
  const { live, asked } = scene();
  const server = await serve(live);
  for (const path of [
    "/api",
    "/api/",
    "/api/task/ABC-1.2",
    "/api/task/--help",
    "/api/task/%zz",
    "/api/view/1",
  ]) {
    const reply = await send(server.port, path);
    expect(reply.status, path).toBe(404);
    expect(JSON.parse(reply.body)).toEqual({
      error: "There's nothing at this address.",
    });
  }
  expect(asked).toEqual([]);
});

test("/api/view without an open page runs one round and gives the view", async () => {
  const { live, rounds } = scene();
  const server = await serve(live);
  const reply = await send(server.port, "/api/view");
  expect(reply.status).toBe(200);
  expect(reply.headers["cache-control"]).toBe("no-store");
  expect(JSON.parse(reply.body)).toMatchObject({
    number: 1,
    state: "current",
    reason: null,
    repository: "demo",
    kind: "legacy",
    release: { tag: null },
    elsewhere: { branches: 1, worktrees: 0 },
    view: { tasks: [], ready: { ids: [] } },
  });
  expect(rounds()).toBe(1);
});

test("a change gives a new number; ten open pages cause one round", async () => {
  const { live, rounds, change } = scene();
  const server = await serve(live);
  const pages = Array.from({ length: 10 }, () => follow(server.port));
  await until(() => pages.every((page) => page.numbers.includes(1)));
  await pause(2_500);
  expect(rounds()).toBe(1);
  change();
  await until(() => pages.every((page) => page.numbers.includes(2)));
  expect(rounds()).toBe(2);
});

test("a branch or package.json that changes gives a new number", async () => {
  const { live, root, outputs, rounds } = scene();
  const server = await serve(live);
  const page = follow(server.port);
  await until(() => page.numbers.includes(1));
  outputs["branchList-1"] = "refs/heads/main a\nrefs/heads/other b\n";
  await until(() => page.numbers.includes(2), 3_000);
  expect(live.current().elsewhere.branches).toBe(2);
  writeFileSync(join(root, "package.json"), '{"version":"3.0.0"}');
  await until(() => page.numbers.includes(3), 3_000);
  expect(live.current().release?.packageVersion).toBe("3.0.0");
  // No record changed, so no record was asked for again.
  expect(rounds()).toBe(1);
});

test("an error that stays makes the view old, with the sentence", async () => {
  const { live } = scene({ broken: true });
  const server = await serve(live);
  const reply = await send(server.port, "/api/view");
  expect(JSON.parse(reply.body)).toMatchObject({
    state: "old",
    reason: "Opum Tasks reports an invalid record.",
    view: null,
  });
});

const TIMED_OUT = "Opum Tasks didn't answer within 10 seconds.";

test("a command at its time limit gives old and the reason after one round", async () => {
  const { live, rounds } = scene({ timesOut: true });
  const server = await serve(live);
  const reply = await send(server.port, "/api/view");
  expect(JSON.parse(reply.body)).toMatchObject({
    number: 1,
    state: "old",
    reason: TIMED_OUT,
    view: null,
  });
  expect(rounds()).toBe(1);
});

test.each(["hangs", "times-out"] as const)(
  "a Git that %s: old, and the reason names Git",
  async (git) => {
    const { live, rounds } = scene({ git, speed: 20 });
    const server = await serve(live);
    const reply = await send(server.port, "/api/view");
    expect(JSON.parse(reply.body)).toMatchObject({
      state: "old",
      reason: "Git didn't answer within 10 seconds.",
      view: null,
    });
    expect(rounds()).toBe(0);
  },
);

test("commands that don't answer: the first old already has the reason", async () => {
  const { live } = scene({ hang: true, speed: 20 });
  const server = await serve(live);
  const reply = await send(server.port, "/api/view");
  expect(JSON.parse(reply.body)).toMatchObject({
    number: 1,
    state: "old",
    reason: TIMED_OUT,
  });
});

test("a look at package.json that never returns: /api/view answers, and no second look starts", async () => {
  let looks = 0;
  const { live } = scene({
    speed: 20,
    lookAtPackage: () => {
      looks += 1;
      return new Promise<string>(() => {});
    },
  });
  const server = await serve(live);
  for (let page = 0; page < 3; page += 1) {
    const reply = await send(server.port, "/api/view");
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({
      state: "current",
      release: null,
      view: { tasks: [] },
    });
  }
  expect(looks).toBe(1);
}, 15_000);

test("commands that never end aren't asked again by pages that open later", async () => {
  const { live, rounds } = scene({ stuck: true, speed: 20 });
  const server = await serve(live);
  for (let page = 0; page < 3; page += 1) {
    const reply = await send(server.port, "/api/view");
    expect(JSON.parse(reply.body)).toMatchObject({ state: "old", view: null });
  }
  expect(rounds()).toBe(1);
}, 15_000);

test("a view that can't be given is one sentence", async () => {
  const written: unknown[] = [];
  const live = {
    ready: () => Promise.reject(new Error("text of a program")),
  } as unknown as Live;
  const response = Object.assign(new EventEmitter(), {
    writeHead: (status: number) => written.push(status),
    end: (body: string) => written.push(JSON.parse(body)),
  });
  handleApi(
    { url: "/api/view", method: "GET", headers: OWN } as never,
    response as never,
    live,
  );
  await until(() => written.length === 2);
  expect(written).toEqual([
    500,
    { error: "Tracker couldn't answer. Reload the page." },
  ]);
});

test("five seconds without a look or a command after the last page closes", async () => {
  const { live, asked, looks } = scene();
  const server = await serve(live);
  const pages = [follow(server.port), follow(server.port)];
  await until(() => pages.every((page) => page.numbers.includes(1)));
  // Positive control: with a page open, Git is asked every second.
  const open = asked.length;
  await pause(1_500);
  expect(asked.length).toBeGreaterThan(open);
  for (const page of pages) page.close();
  await pause(300);
  const before = [asked.length, looks()];
  await pause(5_000);
  expect([asked.length, looks()]).toEqual(before);
}, 15_000);

test("a look that never returns while a page is open makes the view old", async () => {
  const { live, looks, hold, hanging } = scene({ speed: 20 });
  const server = await serve(live);
  const page = follow(server.port);
  await until(() => page.numbers.includes(1));
  hold();
  await until(() => page.numbers.includes(2));
  expect(live.current()).toMatchObject({
    state: "old",
    reason: null,
    view: { tasks: [] },
  });
  // Only the one look is out, however long it takes.
  const asked = looks();
  await pause(500);
  expect([looks(), hanging()]).toEqual([asked, 1]);
  const reply = await send(server.port, "/api/view");
  expect(JSON.parse(reply.body)).toMatchObject({ state: "old", reason: null });
});

test("a first look that never returns answers old, without a view", async () => {
  const { live, hold } = scene({ speed: 20 });
  const server = await serve(live);
  hold();
  const reply = await send(server.port, "/api/view");
  expect(JSON.parse(reply.body)).toMatchObject({
    state: "old",
    reason: null,
    view: null,
  });
});

test("closing and opening a page during a hanging look: following goes on", async () => {
  const { live, looks, change, hold, hanging, release } = scene();
  const server = await serve(live);
  const first = follow(server.port);
  await until(() => first.numbers.includes(1));
  hold();
  await until(() => hanging() === 1);
  first.close();
  await pause(200);
  change();
  const asked = looks();
  const second = follow(server.port);
  await until(() => second.numbers.includes(1));
  await pause(1_500);
  expect(looks()).toBe(asked);
  release();
  await until(() => second.numbers.includes(2));
  expect(live.current().state).toBe("current");
});

test("after closing, the view from before isn't current until looked at", async () => {
  const { live, hold, release } = scene();
  expect((await live.ready()).state).toBe("current");
  hold();
  let answered = false;
  const again = live.ready().then((view) => {
    answered = true;
    return view;
  });
  await pause(200);
  expect(answered).toBe(false);
  expect(live.current()).toMatchObject({ state: "loading", view: null });
  release();
  // The files are as they were, so it is the same view under the same number.
  expect(await again).toMatchObject({
    number: 1,
    state: "current",
    view: { tasks: [] },
  });
});

test("after closing, a first round that isn't quiet hands out nothing unchecked", async () => {
  const { live, restless } = scene({ speed: 20 });
  expect((await live.ready()).state).toBe("current");
  restless();
  expect((await live.ready()).state).toBe("changing");
});

test("closing the last page ends the commands that run", async () => {
  const { live, signals, rounds } = scene({ hang: true });
  const server = await serve(live);
  const page = follow(server.port);
  await until(() => rounds() === 1 && signals.length === 6);
  expect(signals.map((signal) => signal?.aborted)).toEqual(
    Array(6).fill(false),
  );
  page.close();
  await until(() => signals.every((signal) => signal?.aborted === true));
});

test("a reader that doesn't keep up gets no queue, only the newest number", () => {
  const written: string[] = [];
  let listener = (_number: number) => {};
  let number = 0;
  const live = {
    current: () => ({ number }),
    subscribe: (given: (value: number) => void) => {
      listener = given;
      return () => {};
    },
  } as unknown as Live;
  const response = Object.assign(new EventEmitter(), {
    writeHead: () => {},
    write: (text: string) => {
      written.push(text);
      return false;
    },
  });
  handleApi(
    { url: "/api/changes", method: "GET", headers: OWN } as never,
    response as never,
    live,
  );
  for (number = 1; number <= 1_000; number += 1) listener(number);
  expect(written).toEqual(["data: 0\n\n"]);
  expect(response.listenerCount("drain")).toBe(1);
  response.emit("drain");
  expect(written).toEqual(["data: 0\n\n", "data: 1000\n\n"]);
});
