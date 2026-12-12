import { expect, test } from "bun:test";

import { TrackerRecordError } from "../src/adapters/records/codec.ts";
import { DuplicateTaskIdError } from "../src/application/load-tracker.ts";
import {
  boundDisplayedUri,
  escapeNonPrintable,
  formatLoadError,
  MAX_DISPLAYED_URI,
} from "../src/cli/error-display.ts";
import { UnknownRecordVersionError } from "../src/domain/record-version.ts";

test("printable ASCII is kept and everything else is escaped", () => {
  expect(escapeNonPrintable("https://example.test/task.json")).toBe(
    "https://example.test/task.json",
  );
  expect(escapeNonPrintable("\u007f")).toBe("\\u{007F}");
  expect(escapeNonPrintable("\u009b")).toBe("\\u{009B}");
  expect(escapeNonPrintable("  ")).toBe("\\u{2028}\\u{2029}");
  expect(escapeNonPrintable("‮")).toBe("\\u{202E}");
});

test("a long URI is bounded and says how much was dropped", () => {
  const uri = `https://example.test/${"a".repeat(300)}`;
  const bounded = boundDisplayedUri(uri);
  expect(bounded).toContain(`…(${uri.length - MAX_DISPLAYED_URI} more)`);
  expect(bounded).not.toContain("a".repeat(MAX_DISPLAYED_URI + 1));
  expect(boundDisplayedUri("short")).toBe("short");
});

test("a hostile unlisted $schema URI is bounded, escaped and named", () => {
  const uri = `https://example.test/‮\u009b<script>/${"a".repeat(260)}`;
  const cause = new UnknownRecordVersionError(JSON.stringify(uri), "$schema");
  const error = new TrackerRecordError(
    "/repo/.quest/tasks/X.json",
    cause.message,
    { cause },
  );
  const line = formatLoadError(error);
  expect(line).toContain("/repo/.quest/tasks/X.json");
  expect(line).toContain(
    "is not on this tracker's $schema allow list (none known)",
  );
  expect(line).toContain("\\u{202E}");
  expect(line).toContain("\\u{009B}");
  expect(line).toContain("<script>"); // printable ASCII is not stripped
  expect(line).toContain("more)");
  expect(line).not.toContain("‮");
  expect(line).not.toContain("\u009b");
  expect(line).not.toContain("a".repeat(MAX_DISPLAYED_URI + 1));
});

test("a schemaVersion error is bounded, escaped and named", () => {
  const cause = new UnknownRecordVersionError("2", "schemaVersion");
  const line = formatLoadError(
    new TrackerRecordError("/repo/.quest/tasks/X.json", cause.message, {
      cause,
    }),
  );
  expect(line).toContain("/repo/.quest/tasks/X.json");
  expect(line).toContain(
    "task record schemaVersion 2 is not the known version 1",
  );
});

test("a huge schemaVersion value is bounded", () => {
  const huge = "x".repeat(500);
  const cause = new UnknownRecordVersionError(
    JSON.stringify(huge),
    "schemaVersion",
  );
  const line = formatLoadError(
    new TrackerRecordError("/repo/.quest/tasks/X.json", cause.message, {
      cause,
    }),
  );
  expect(line).toContain("more)");
  expect(line).not.toContain(huge);
});

test("the allow-list wording is derived from the list, so it cannot go stale (OTRK-7 item 6)", () => {
  const cause = new UnknownRecordVersionError(
    JSON.stringify("https://example.test/task-v2.json"),
    "$schema",
  );
  const error = new TrackerRecordError(
    "/repo/.quest/tasks/X.json",
    cause.message,
    { cause },
  );
  expect(formatLoadError(error)).toContain("allow list (none known)");
  expect(
    formatLoadError(error, ["https://example.test/task-v1.json"]),
  ).toContain("allow list (known: https://example.test/task-v1.json)");
});

test("a duplicate-id error keeps every file name, escaped", () => {
  const line = formatLoadError(
    new DuplicateTaskIdError([
      { id: "OTRK-1", files: ["/a/‮OTRK-1.json", "/b/OTRK-1.json"] },
    ]),
  );
  expect(line).toContain("\\u{202E}");
  expect(line).toContain("/a/");
  expect(line).toContain("/b/OTRK-1.json");
  expect(line).toContain("OTRK-1");
});

test("a generic error is escaped", () => {
  expect(formatLoadError(new Error("bad \u009b value"))).toBe(
    "bad \\u{009B} value",
  );
  expect(formatLoadError("plain")).toBe("plain");
});
