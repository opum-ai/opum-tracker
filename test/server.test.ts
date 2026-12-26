import { expect, test } from "vitest";
import { createHash } from "node:crypto";
import { connect } from "node:net";

import type { LoadedRecord } from "../src/application/load-tracker.ts";
import type { CurrentRelease } from "../src/application/current-release.ts";
import { clientScript, inlineScriptHash } from "../src/server/render.ts";
import { createHandler, startServer } from "../src/server/serve.ts";
import { noDecisions } from "./helpers/decisions.ts";
import { noPlanner } from "./helpers/planner.ts";
import { record } from "./helpers/records.ts";

const noRelease: CurrentRelease = {
  tag: null,
  tagVersion: null,
  commit: null,
  taggedAt: null,
  packageVersion: null,
  candidate: null,
  packageVersionUnreadable: false,
};

function loaded(records: readonly LoadedRecord[]) {
  return {
    root: "/repo",
    kind: "legacy" as const,
    dataDirectory: ".quest",
    records,
  };
}

function handler(
  records: readonly LoadedRecord[],
  port = 1234,
  release: CurrentRelease = noRelease,
) {
  return createHandler({
    loaded: loaded(records),
    repository: "opum-tracker",
    port,
    release,
    decisions: noDecisions,
    planner: noPlanner,
  });
}

function request(
  port = 1234,
  host: string | null = `127.0.0.1:${port}`,
  path = "/",
  method = "GET",
): Request {
  const headers = new Headers();
  if (host !== null) headers.set("host", host);
  return new Request(`http://127.0.0.1:${port}${path}`, { method, headers });
}

test("GET / with the exact Host serves the page", async () => {
  const response = handler([record({ id: "OTRK-1" })])(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(await response.text()).toContain("OTRK-1");
});

test("the served page carries the Current release tab", async () => {
  const response = handler([], 1234, {
    tag: "v0.1.0",
    tagVersion: "0.1.0",
    commit: "abc1234",
    taggedAt: "2026-12-01T00:00:00+00:00",
    packageVersion: "0.1.0",
    candidate: null,
    packageVersionUnreadable: false,
  })(request());
  const body = await response.text();
  expect(body).toContain(">Current release<");
  expect(body).toContain("abc1234");
});

test("the served page carries the Decisions tab", async () => {
  const response = handler([])(request());
  const body = await response.text();
  expect(body).toContain(">Decisions<");
  expect(body).toContain("No decisions recorded.");
});

test("the served page carries the Planner tab", async () => {
  const response = handler([])(request());
  const body = await response.text();
  expect(body).toContain(">Planner<");
  expect(body).toContain("No milestones recorded.");
});

test("the page carries nosniff and a CSP whose hash matches the served script", async () => {
  const response = handler([])(request());
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const csp = response.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("style-src 'unsafe-inline'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain("form-action 'none'");
  const declared = /script-src 'sha256-([^']+)'/.exec(csp)?.[1];
  expect(declared).toBe(inlineScriptHash());
  const body = await response.text();
  const served = /<script>([\s\S]*)<\/script>/.exec(body)?.[1] ?? "";
  expect(served).toBe(clientScript);
  const servedHash = createHash("sha256")
    .update(served, "utf8")
    .digest("base64");
  expect(declared).toBe(servedHash);
});

test("a foreign Host is rejected (DNS rebinding)", () => {
  for (const host of [
    "evil.example:1234",
    "v2.example.com:1234",
    "127.0.0.1:9999",
    "localhost:9999",
    "[::1]:1234",
  ]) {
    expect(handler([])(request(1234, host)).status).toBe(421);
  }
});

test("a missing Host is rejected", () => {
  expect(handler([])(request(1234, null)).status).toBe(421);
});

test("localhost on the bound port is accepted", () => {
  expect(handler([])(request(1234, "localhost:1234")).status).toBe(200);
});

test("port 80 accepts the bare loopback Host the default port omits (OTRK-7 item 2)", () => {
  for (const host of [
    "127.0.0.1",
    "localhost",
    "127.0.0.1:80",
    "localhost:80",
  ]) {
    expect(handler([], 80)(request(80, host)).status).toBe(200);
  }
  expect(handler([], 80)(request(80, "evil.example")).status).toBe(421);
  expect(handler([], 80)(request(80, "127.0.0.1:81")).status).toBe(421);
});

test("a bare Host is rejected on any other port", () => {
  for (const host of ["127.0.0.1", "localhost"]) {
    expect(handler([], 8080)(request(8080, host)).status).toBe(421);
  }
});

test("GET on any other path is 404", () => {
  expect(handler([])(request(1234, undefined, "/nope")).status).toBe(404);
});

test("every non-GET method is 404: there is no write path", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    expect(handler([])(request(1234, undefined, "/", method)).status).toBe(404);
  }
});

/** Send bytes over a raw connection and return the status of the first answer,
 * or null when the server closed without one. */
function rawStatus(port: number, message: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(message));
    let answer = "";
    socket.setEncoding("latin1");
    socket.setTimeout(5_000, () => {
      socket.destroy();
      reject(new Error("no answer"));
    });
    const done = () => {
      const match = /^HTTP\/1\.1 (\d{3})/.exec(answer);
      resolve(match ? Number(match[1]) : null);
    };
    socket.on("data", (chunk) => {
      answer += chunk;
      if (answer.includes("\r\n\r\n")) {
        done();
        socket.destroy();
      }
    });
    socket.on("end", done);
    socket.on("error", reject);
  });
}

test("no request over a raw connection ends the server", async () => {
  const server = await startServer({
    loaded: loaded([]),
    repository: "opum-tracker",
    release: noRelease,
    decisions: noDecisions,
    planner: noPlanner,
    port: 0,
  });
  try {
    const host = `Host: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`;
    const cases: ReadonlyArray<readonly [string, string, number]> = [
      ["TRACE /", `TRACE / HTTP/1.1\r\n${host}`, 404],
      ["OPTIONS *", `OPTIONS * HTTP/1.1\r\n${host}`, 400],
      ["absolute target", `GET http://example.test/ HTTP/1.1\r\n${host}`, 200],
      ["broken percent encoding", `GET /%zz%2 HTTP/1.1\r\n${host}`, 404],
      ["long URL", `GET /${"a".repeat(8_000)} HTTP/1.1\r\n${host}`, 404],
      ["too long URL", `GET /${"a".repeat(70_000)} HTTP/1.1\r\n${host}`, 431],
      [
        "empty Host",
        "GET / HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n",
        421,
      ],
      ["broken request line", "NOT A REQUEST\r\n\r\n", 400],
    ];
    for (const [name, message, status] of cases) {
      expect(await rawStatus(server.port, message), name).toBe(status);
      const after = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(after.status, `GET after ${name}`).toBe(200);
      await after.text();
    }
  } finally {
    server.stop(true);
  }
});

test("a request with more than one Host line is refused", async () => {
  const server = await startServer({
    loaded: loaded([]),
    repository: "opum-tracker",
    release: noRelease,
    decisions: noDecisions,
    planner: noPlanner,
    port: 0,
  });
  try {
    const right = `127.0.0.1:${server.port}`;
    const get = (lines: readonly string[]) =>
      `GET / HTTP/1.1\r\n${lines.join("\r\n")}\r\nConnection: close\r\n\r\n`;
    const filler = Array.from({ length: 1_100 }, () => "a:b");
    const cases: ReadonlyArray<readonly [string, readonly string[], number]> = [
      ["one right line", [`Host: ${right}`], 200],
      ["right first", [`Host: ${right}`, "Host: evil.example"], 421],
      ["wrong first", ["Host: evil.example", `Host: ${right}`], 421],
      ["other case", [`hOsT: ${right}`, `HOST: ${right}`], 421],
      [
        "after many other lines",
        [`Host: ${right}`, ...filler, "Host: evil.example"],
        421,
      ],
    ];
    for (const [name, lines, status] of cases) {
      expect(await rawStatus(server.port, get(lines)), name).toBe(status);
      const after = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(after.status, `GET after ${name}`).toBe(200);
      await after.text();
    }
  } finally {
    server.stop(true);
  }
});

test("startServer binds 127.0.0.1 on a real port (AC11)", async () => {
  const server = await startServer({
    loaded: loaded([]),
    repository: "opum-tracker",
    release: noRelease,
    decisions: noDecisions,
    planner: noPlanner,
    port: 0,
  });
  try {
    expect(server.url.hostname).toBe("127.0.0.1");
    expect(server.port).toBeGreaterThan(0);
    expect(server.url.port).toBe(String(server.port));
    const response = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(response.status).toBe(200);
  } finally {
    server.stop(true);
  }
});
