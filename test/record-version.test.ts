import { expect, test } from "bun:test";

import {
  checkRecordVersion,
  KNOWN_RECORD_SCHEMA_URIS,
  KNOWN_RECORD_SCHEMA_VERSION,
  UnknownRecordVersionError,
} from "../src/domain/record-version.ts";

test("a record with no $schema reads as v1", () => {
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

test("any declared $schema not on the list fails closed, naming the URI", () => {
  const uris = [
    "https://example.test/task-v1.json",
    "https://example.test/v1/task-v2.json",
    "https://example.test/task.v01.json",
    "https://example.test/task.json?version=2",
    "https://v2.example.com/task.json",
    "https://example.test/task.json",
    "http://json-schema.org/draft-07/schema#",
  ];
  for (const uri of uris) {
    let thrown: unknown;
    try {
      checkRecordVersion({ $schema: uri });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(UnknownRecordVersionError);
    expect((thrown as UnknownRecordVersionError).message).toContain(uri);
  }
});

test("a non-string $schema fails closed in the seam (N1)", () => {
  for (const value of [2, null, true, { url: "x" }, ["x"]]) {
    expect(() => checkRecordVersion({ $schema: value })).toThrow(
      UnknownRecordVersionError,
    );
  }
});

test("an injected known URI is accepted; the allow list is the rule (B3)", () => {
  const uri = "https://example.test/task-v2.json";
  expect(() => checkRecordVersion({ $schema: uri }, [uri])).not.toThrow();
  // A mutant that ignores the list and rejects everything leaves the assertion
  // above red; accepting everything instead fails the unlisted-URI test above.
  expect(() => checkRecordVersion({ $schema: uri })).toThrow(
    UnknownRecordVersionError,
  );
});

test("no record schema URI is published yet, so the known list is empty", () => {
  expect(KNOWN_RECORD_SCHEMA_URIS).toEqual([]);
  expect(KNOWN_RECORD_SCHEMA_VERSION).toBe(1);
});
