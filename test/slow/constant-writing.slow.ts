// OTRK-18, spec test 21: during 30 seconds of constant writing there is one
// round at a time and the data is at most 7 seconds old; 3 seconds after the
// end everything is quiet.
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
  follow,
  type Following,
  pause,
  retitle,
  taskFile,
  titleOf,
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

/** The number of the write a view shows; 0 is the state before the first. */
function shown(view: LiveView): number {
  const match = /^Write (\d+)$/.exec(titleOf(view, "DEM-2") ?? "");
  return match === null ? 0 : Number(match[1]);
}

describe.skipIf(process.platform === "win32")("constant writing", () => {
  test.each([40, 2000] as const)(
    "30 seconds of writing to %i tasks",
    async (tasks) => {
      const project = createProject({ tasks, layout: "new", seed: 63 });
      const following = follow(project);
      followed.push(following);
      const { live, views, log } = following;
      await until(() => live.current().state === "current", 30_000, "a view");

      const written: number[] = [0];
      let oldest = 0;
      const look = (): void => {
        const missing = written[shown(live.current()) + 1];
        if (missing !== undefined)
          oldest = Math.max(oldest, performance.now() - missing);
      };
      const began = performance.now();
      while (performance.now() - began < 30_000) {
        written.push(performance.now());
        retitle(taskFile(project, "DEM-2"), `Write ${written.length - 1}`);
        for (let part = 0; part < 4; part += 1) {
          await pause(50);
          look();
        }
      }
      const last = written.length - 1;
      const settled = await until(
        () =>
          live.current().state === "current" && shown(live.current()) === last,
        3_000,
        "the last write",
      );
      await pause(3_000 - settled);
      const commands = log().length;
      await pause(2_000);
      expect(log().length).toBe(commands);

      const starts = following.roundStarts();
      const gaps = starts
        .slice(1)
        .map((at, index) => at - (starts[index] ?? at));
      console.log(
        `constant writing, ${tasks} tasks: ${starts.length} rounds, data at most ${Math.round(oldest)} ms old, closest rounds ${Math.round(Math.min(...gaps))} ms apart, quiet after ${Math.round(settled)} ms`,
      );
      expect(oldest).toBeLessThanOrEqual(7_000);
      expect(following.mostAtOnce()).toBe(1);
      // At most one per second; a round is asked a moment after it begins.
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(900);
      // Positive control: the writing was followed while it went on.
      expect(views.some((view) => view.state === "changing")).toBe(true);
      expect(views.filter((view) => view.state === "old")).toEqual([]);
    },
    200_000,
  );
});
