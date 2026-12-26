// What the server is given, for tests that build a page from records in memory.
import type { CurrentRelease } from "../../src/application/current-release.ts";
import type { TrackerJson } from "../../src/model/json.ts";
import { noDecisions } from "./decisions.ts";
import { buildIssueRows } from "./old-issues.ts";
import type { LoadedRecord } from "./old-load-tracker.ts";
import { buildOverview } from "./old-overview.ts";
import { noPlanner } from "./planner.ts";

export const noRelease: CurrentRelease = {
  tag: null,
  tagVersion: null,
  commit: null,
  taggedAt: null,
  packageVersion: null,
  candidate: null,
  packageVersionUnreadable: false,
};

export function pageData(
  records: readonly LoadedRecord[] = [],
  release: CurrentRelease = noRelease,
): TrackerJson {
  const loaded = {
    root: "/repo",
    kind: "legacy" as const,
    dataDirectory: ".quest",
    records,
  };
  return {
    repository: "opum-tracker",
    kind: loaded.kind,
    dataDirectory: loaded.dataDirectory,
    overview: buildOverview(loaded, "opum-tracker"),
    issues: buildIssueRows(records),
    release,
    decisions: noDecisions as TrackerJson["decisions"],
    planner: noPlanner,
  };
}
