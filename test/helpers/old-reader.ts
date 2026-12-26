// OTRK-18 test helper: what `--json` printed while Tracker read the record
// files itself. It is the comparison for the output built from the commands.
// Step 1 proved this reader equal to 1.0.0.
//
// The one difference the commands are allowed: decisions and milestones come
// sorted by id, not in the order of the file.
import { readRepositoryName } from "../../src/application/repository.ts";
import { loadDecisions } from "./old-decisions.ts";
import { buildIssueRows } from "./old-issues.ts";
import { loadTracker } from "./old-load-tracker.ts";
import { buildOverview } from "./old-overview.ts";
import { loadPlanner } from "./old-planner.ts";
import { readRelease } from "./release.ts";

function byId(a: { id: string }, b: { id: string }): number {
  return a.id.localeCompare(b.id, "en", { numeric: true });
}

/** The exact text of `--json`, with its last line end. */
export async function oldReaderJson(root: string): Promise<string> {
  const warn = () => {};
  const loaded = await loadTracker(root, { warn });
  const repository = await readRepositoryName(root, loaded.dataDirectory);
  const release = await readRelease(root, { warn });
  const decisions = await loadDecisions(
    loaded.root,
    loaded.dataDirectory,
    loaded.records,
  );
  const planner = await loadPlanner(
    loaded.root,
    loaded.dataDirectory,
    loaded.records,
  );
  return `${JSON.stringify(
    {
      repository,
      kind: loaded.kind,
      dataDirectory: loaded.dataDirectory,
      overview: buildOverview(loaded, repository),
      issues: buildIssueRows(loaded.records),
      release,
      decisions: {
        ...decisions,
        decisions: [...decisions.decisions].sort(byId),
      },
      planner: { milestones: [...planner.milestones].sort(byId) },
    },
    null,
    2,
  )}\n`;
}
