import { expect, test } from "bun:test";

import {
  checkRecordVersion,
  KNOWN_RECORD_SCHEMA_URIS,
  KNOWN_RECORD_SCHEMA_VERSION,
  UnknownRecordVersionError,
} from "../src/domain/record-version.ts";

test("an absent declaration is the known version", () => {
  expect(() => checkRecordVersion({ id: "OTRK-1" })).not.toThrow();
  expect(() => checkRecordVersion(null)).not.toThrow();
});

test("the known schemaVersion passes", () => {
  expect(() =>
    checkRecordVersion({ schemaVersion: KNOWN_RECORD_SCHEMA_VERSION }),
  ).not.toThrow();
});

test("an unknown schemaVersion fails closed and names the value and source", () => {
  try {
    checkRecordVersion({ schemaVersion: 2 });
    throw new Error("expected checkRecordVersion to throw");
  } catch (error) {
    expect(error).toBeInstanceOf(UnknownRecordVersionError);
    const failure = error as UnknownRecordVersionError;
    expect(failure.declared).toBe("2");
    expect(failure.source).toBe("schemaVersion");
  }
});

test("a string schemaVersion is not the known number", () => {
  expect(() => checkRecordVersion({ schemaVersion: "1" })).toThrow(
    UnknownRecordVersionError,
  );
});

test("any unknown version token in $schema fails closed (B3)", () => {
  const uris = [
    "https://example.test/v2",
    "https://example.test/task.v2.json",
    "https://example.test/task-v2.json",
    "https://example.test/task_v2.json",
    "https://example.test/task-v2.json#frag",
    "https://example.test/task.json?v2",
    "https://example.test/v1/task-v2.json",
    "https://example.test/task.v01.json",
    "https://example.test/task-v10.json",
    "https://example.test/TASK-V2.JSON",
  ];
  for (const uri of uris) {
    expect(() => checkRecordVersion({ $schema: uri })).toThrow(
      UnknownRecordVersionError,
    );
  }
});

test("a $schema with no version token reads as v1, but a v1 token does not", () => {
  expect(() =>
    checkRecordVersion({ $schema: "http://json-schema.org/draft-07/schema#" }),
  ).not.toThrow();
  // No v1 exemption: the known-URI list is empty, so any versioned URI fails
  // closed, including one carrying v1.
  expect(() =>
    checkRecordVersion({ $schema: "https://example.test/task-v1.json" }),
  ).toThrow(UnknownRecordVersionError);
});

test("a non-string $schema fails closed in the seam (N1)", () => {
  for (const value of [2, null, true, { url: "x" }, ["x"]]) {
    expect(() => checkRecordVersion({ $schema: value })).toThrow(
      UnknownRecordVersionError,
    );
  }
});

test("an injected known URI accepts even with a version token (B3 accept half)", () => {
  const uri = "https://example.test/task-v2.json";
  expect(() => checkRecordVersion({ $schema: uri }, [uri])).not.toThrow();
  // The same URI without the injected list still fails closed: a mutation that
  // rejects every versioned URI regardless of the known list leaves the
  // assertion above red.
  expect(() => checkRecordVersion({ $schema: uri })).toThrow(
    UnknownRecordVersionError,
  );
});

test("no record schema URI is published yet, so the known list is empty", () => {
  expect(KNOWN_RECORD_SCHEMA_URIS).toEqual([]);
  expect(KNOWN_RECORD_SCHEMA_VERSION).toBe(1);
});
