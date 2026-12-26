import { expect, test } from "bun:test";
import { createHash } from "node:crypto";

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
