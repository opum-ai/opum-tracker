// OTRK-18: an error the server reports after it listens, such as a failed
// accept, is one line on stderr and does not end the program.
import { expect, test, vi } from "vitest";
import type { Server as HttpServer } from "node:http";

import { startServer } from "../src/server/serve.ts";
import { noDecisions } from "./helpers/decisions.ts";
import { noPlanner } from "./helpers/planner.ts";

const made = vi.hoisted(() => ({ servers: [] as unknown[] }));

vi.mock("node:http", async (load) => {
  const real = await load<typeof import("node:http")>();
  return {
    ...real,
    createServer: (...args: Parameters<typeof real.createServer>) => {
      const server = real.createServer(...args);
      made.servers.push(server);
      return server;
    },
  };
});

test("an error after listening started is one line on stderr, and the page stays", async () => {
  const lines = vi.spyOn(console, "error").mockImplementation(() => {});
  const server = await startServer({
    loaded: {
      root: "/repo",
      kind: "legacy",
      dataDirectory: ".quest",
      records: [],
    },
    repository: "opum-tracker",
    release: {
      tag: null,
      tagVersion: null,
      commit: null,
      taggedAt: null,
      packageVersion: null,
      candidate: null,
      packageVersionUnreadable: false,
    },
    decisions: noDecisions,
    planner: noPlanner,
  });
  try {
    const [inner] = made.servers as HttpServer[];
    inner?.emit("error", new Error("accept EMFILE"));
    expect(lines.mock.calls).toEqual([
      ["opum-tracker: the server reported an error: accept EMFILE"],
    ]);
    expect((await fetch(server.url)).status).toBe(200);
  } finally {
    server.stop(true);
    lines.mockRestore();
  }
});
