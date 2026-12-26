// OTRK-18, spec test 3: 20 branch switches with 2,000 tasks give no wrong
// number and no false error. Without the second look at the file times the
// same test finds wrong numbers.
import { utimesSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import type { LiveView } from "../../src/data/live.ts";
import { endStartedPrograms } from "../helpers/leftovers.ts";
import {
  cleanupProjects,
  createProject,
  lockLargeProjects,
  unlockLargeProjects,
} from "../helpers/project.ts";
import {
  type Delays,
  follow,
  type Following,
  git,
  otherBranch,
  pause,
  taskFile,
  until,
} from "./helpers.ts";

const followed: Following[] = [];
beforeAll(lockLargeProjects, 900_000);
afterEach(async () => {
  const left: string[] = [];
  for (const following of followed.splice(0))
    left.push(...(await following.end()));
  cleanupProjects();
  expect(left).toEqual([]);
});
afterAll(async () => {
  unlockLargeProjects();
  expect(await endStartedPrograms()).toEqual([]);
});

/** The list of all tasks is read at once, everything else later. */
const DELAYS: Delays = {
  ready: 1_000,
  question: 1_100,
  decision: 1_200,
  milestone: 1_300,
  draft: 1_400,
};

/** Everything of a view that holds a number or a name from a record. */
function numbers(view: LiveView): string {
  const found = view.view;
  if (found === null) return "no view";
  const ids = (rows: readonly { readonly id: string }[]) =>
    rows.map((row) => row.id);
  return JSON.stringify([
    found.tasks.map((task) => `${task.id} ${task.status}`),
    found.ready,
    ids(found.questions),
    ids(found.decisions),
    ids(found.milestones),
    ids(found.drafts),
  ]);
}

async function twentySwitches(verify: boolean) {
  const project = createProject({ tasks: 2000, layout: "new", seed: 64 });
  otherBranch(project);
  const following = follow(project, { delays: DELAYS, verify });
  followed.push(following);
  const { live, views, log } = following;

  const idle = (): boolean =>
    log().filter((line) => line.code === undefined).length ===
    log().filter((line) => line.code !== undefined).length;
  const settled = async (expected?: string): Promise<string> => {
    await until(
      () =>
        idle() &&
        live.current().state === "current" &&
        (expected === undefined || numbers(live.current()) === expected),
      60_000,
      "a quiet view",
    );
    // Long enough that the next round may start at once.
    await pause(1_100);
    return numbers(live.current());
  };

  // Each branch once, left alone: what its numbers are.
  const main = await settled();
  git(project, "switch", "-q", "other");
  await until(() => numbers(live.current()) !== main, 60_000, "the change");
  const other = await settled();
  git(project, "switch", "-q", "main");
  await settled(main);
  expect(other).not.toBe(main);
  const before = views.length;

  let branch = "main";
  for (let count = 0; count < 20; count += 1) {
    // Something starts a round; the switch comes while its commands run,
    // after the list of all tasks has been read.
    const lines = log().length;
    const now = new Date();
    utimesSync(taskFile(project, "DEM-2"), now, now);
    await until(
      () =>
        log()
          .slice(lines)
          .some(
            (line) =>
              line.code !== undefined &&
              line.args[0] === "task" &&
              !line.args.includes("--ready"),
          ),
      60_000,
      "the list of tasks",
    );
    branch = branch === "main" ? "other" : "main";
    git(project, "switch", "-q", branch);
    await settled(branch === "main" ? main : other);
  }

  const seen = views.slice(before);
  return {
    wrong: seen.filter(
      (view) =>
        view.state === "current" &&
        numbers(view) !== main &&
        numbers(view) !== other,
    ).length,
    errors: seen.filter(
      (view) =>
        view.state === "old" ||
        view.reason !== null ||
        (view.view !== null && "unavailable" in view.view.ready),
    ).length,
    changing: seen.filter((view) => view.state === "changing").length,
    views: seen.length,
  };
}

describe.skipIf(process.platform === "win32")("branch switches", () => {
  test("20 switches with 2,000 tasks: no wrong number, no false error", async () => {
    const result = await twentySwitches(true);
    console.log(`branch switches: ${JSON.stringify(result)}`);
    expect(result.views).toBeGreaterThanOrEqual(20);
    expect(result).toMatchObject({ wrong: 0, errors: 0 });
  }, 600_000);

  test("without the second look, the same switches give wrong numbers", async () => {
    const result = await twentySwitches(false);
    console.log(`branch switches without the rule: ${JSON.stringify(result)}`);
    expect(result.wrong).toBeGreaterThan(0);
  }, 600_000);
});
