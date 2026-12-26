// OTRK-18 (A1): the contract zod 4.6.7 gives the answer checks (design section
// 3, order point 3). The exact messages and behaviours here are what a failed
// record is reported with, and what keeps an extra field of a newer format
// from failing the read: if a zod upgrade changes one of them, this file goes
// red before the page can show wrong data.
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";

import { z } from "zod";

/** The installed zod is exactly the version the order pins. */
test("zod 4.6.7 is installed", () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL("../node_modules/zod/package.json", import.meta.url),
      "utf8",
    ),
  ) as { version: string };
  expect(manifest.version).toBe("4.6.7");
});

/**
 * The shape of one checked answer: only the fields the tracker uses, an
 * unknown extra field kept, a missing one refused.
 */
const answerSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9]*-[1-9][0-9]*$/),
    title: z.string().min(1),
    status: z.string().min(1),
    priority: z.union([z.string(), z.null()]),
    updatedAt: z.string().min(1),
    ordinal: z.number().finite().optional(),
  })
  .passthrough();

type ValidAnswer = {
  id: string;
  title: string;
  status: string;
  priority: string | null;
  updatedAt: string;
  ordinal?: number;
  [key: string]: unknown;
};

const valid: ValidAnswer = {
  id: "OTRK-18",
  title: "Live overview",
  status: "In progress",
  priority: null,
  updatedAt: "2026-12-26T00:00:00.000Z",
};

test("a missing field has the exact message", () => {
  const parsed = answerSchema.safeParse({});
  expect(parsed.success).toBe(false);
  if (parsed.success) throw new Error("expected a failed parse");
  const issue = parsed.error.issues.find(
    (found) => found.path.join(".") === "id",
  );
  expect(issue?.code).toBe("invalid_type");
  expect(issue?.message).toBe(
    "Invalid input: expected string, received undefined",
  );
});

test("a wrong type has the exact message", () => {
  const parsed = answerSchema.safeParse({
    id: 42,
    title: 7,
    status: true,
    priority: "high",
    updatedAt: "2026-12-26T00:00:00.000Z",
  });
  expect(parsed.success).toBe(false);
  if (parsed.success) throw new Error("expected a failed parse");
  expect(
    parsed.error.issues.find((issue) => issue.path.join(".") === "id")?.message,
  ).toBe("Invalid input: expected string, received number");
  expect(
    parsed.error.issues.find((issue) => issue.path.join(".") === "title")
      ?.message,
  ).toBe("Invalid input: expected string, received number");
  expect(
    parsed.error.issues.find((issue) => issue.path.join(".") === "status")
      ?.message,
  ).toBe("Invalid input: expected string, received boolean");
});

test("a pattern mismatch has the exact message", () => {
  const parsed = answerSchema.safeParse({ ...valid, id: "no-pattern" });
  expect(parsed.success).toBe(false);
  if (parsed.success) throw new Error("expected a failed parse");
  const issue = parsed.error.issues.find(
    (found) => found.path.join(".") === "id",
  );
  expect(issue?.code).toBe("invalid_format");
  expect(issue?.message).toBe(
    "Invalid string: must match pattern /^[A-Za-z][A-Za-z0-9]*-[1-9][0-9]*$/",
  );
});

test("a union mismatch has the exact message", () => {
  const parsed = answerSchema.safeParse({ ...valid, priority: 5 });
  expect(parsed.success).toBe(false);
  if (parsed.success) throw new Error("expected a failed parse");
  const issue = parsed.error.issues.find(
    (found) => found.path.join(".") === "priority",
  );
  expect(issue?.code).toBe("invalid_union");
  expect(issue?.message).toBe("Invalid input");
});

test("an unknown extra key is kept", () => {
  const parsed = answerSchema.safeParse({
    ...valid,
    futureField: "of a newer format",
  });
  expect(parsed.success).toBe(true);
  if (!parsed.success) throw new Error("expected a valid parse");
  expect(parsed.data.futureField).toBe("of a newer format");
});

test("an absent optional field stays absent", () => {
  const parsed = answerSchema.parse(valid);
  expect("ordinal" in parsed).toBe(false);
  expect(parsed.ordinal).toBeUndefined();
});

test("abortEarly stops at the first error (z.validate)", () => {
  const boom = (value: string): string => {
    if (value === "boom-input") throw new RangeError("boom");
    return value;
  };
  const schema = z.object({
    a: z.number(),
    b: z.string().transform(boom),
  });
  // The first failure settles the answer before the transform of `b` runs.
  expect(z.validate(schema, { a: "bad", b: "boom-input" })).toBe(false);
  expect(z.validate(schema, { a: 1, b: "ok" })).toBe(true);
  // safeParse keeps collecting: it reaches the transform and it throws.
  expect(() => schema.safeParse({ a: "bad", b: "boom-input" })).toThrow(
    RangeError,
  );
});
