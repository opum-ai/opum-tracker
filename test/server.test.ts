import { expect, test } from "bun:test";

import type { LoadedRecord } from "../src/application/load-tracker.ts";
import { createHandler } from "../src/server/serve.ts";
import { record } from "./helpers/records.ts";

function handler(records: readonly LoadedRecord[]) {
  return createHandler(
    {
      root: "/repo",
      kind: "legacy",
      dataDirectory: ".quest",
      records,
    },
    "opum-tracker",
  );
}

test("GET / serves the page", async () => {
  const response = handler([record({ id: "OTRK-1" })])(
    new Request("http://127.0.0.1/"),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/html");
  const body = await response.text();
  expect(body).toContain("OTRK-1");
});

test("GET on any other path is 404", () => {
  const response = handler([])(new Request("http://127.0.0.1/nope"));
  expect(response.status).toBe(404);
});

test("every non-GET method is 404: there is no write path", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const response = handler([])(new Request("http://127.0.0.1/", { method }));
    expect(response.status).toBe(404);
  }
});
