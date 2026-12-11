import { expect, test } from "bun:test";

import {
  checkRecordVersion,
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

test("an unknown version in a $schema URI fails closed", () => {
  try {
    checkRecordVersion({ $schema: "https://example.test/task-v2.json" });
    throw new Error("expected checkRecordVersion to throw");
  } catch (error) {
    const failure = error as UnknownRecordVersionError;
    expect(failure.source).toBe("$schema");
  }
});

test("a $schema URI without a version token is not a version declaration", () => {
  expect(() =>
    checkRecordVersion({ $schema: "http://json-schema.org/draft-07/schema#" }),
  ).not.toThrow();
});
