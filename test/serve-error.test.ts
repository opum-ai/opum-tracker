// OTRK-18: an error the server reports after it listens, such as a failed
// accept, is one line on stderr and does not end the program.
import { expect, test, vi } from "vitest";
import type { Server as HttpServer } from "node:http";

import { startServer } from "../src/server/serve.ts";
import { pageData } from "./helpers/page-data.ts";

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

test("the same error three times prints one line; a different one prints again; the page stays", async () => {
  const lines = vi.spyOn(console, "error").mockImplementation(() => {});
  const server = await startServer({ data: pageData() });
  try {
    const [inner] = made.servers as HttpServer[];
    inner?.emit("error", new Error("accept EMFILE"));
    inner?.emit("error", new Error("accept EMFILE"));
    inner?.emit("error", new Error("accept EMFILE"));
    expect(lines.mock.calls).toEqual([
      ["opum-tracker: the server reported an error: accept EMFILE"],
    ]);
    inner?.emit("error", new Error("accept EMFILE: three times"));
    expect(lines.mock.calls).toEqual([
      ["opum-tracker: the server reported an error: accept EMFILE"],
      [
        "opum-tracker: the server reported an error: accept EMFILE: three times",
      ],
    ]);
    expect((await fetch(server.url)).status).toBe(200);
  } finally {
    server.stop(true);
    lines.mockRestore();
  }
});
