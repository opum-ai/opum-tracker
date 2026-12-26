// OTRK-18, spec test 2: 60 changes, each shown within 2 seconds, none missed.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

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

describe.skipIf(process.platform === "win32")("changes", () => {
  test.each([40, 2000] as const)(
    "60 changes to %i tasks are each shown within 2 seconds",
    async (tasks) => {
      const project = createProject({ tasks, layout: "new", seed: 61 });
      const following = follow(project);
      followed.push(following);
      const { live, views } = following;
      await until(() => live.current().state === "current", 30_000, "a view");

      const times: number[] = [];
      for (let change = 1; change <= 60; change += 1) {
        const title = `Change ${change} of 60`;
        retitle(taskFile(project, "DEM-2"), title);
        times.push(
          await until(
            () => titleOf(live.current(), "DEM-2") === title,
            2_000,
            title,
          ),
        );
        // Another place in the second each time.
        await pause((change * 137) % 400);
      }
      console.log(
        `changes, ${tasks} tasks: slowest ${Math.round(Math.max(...times))} ms`,
      );
      expect(times).toHaveLength(60);
      expect(views.filter((view) => view.state === "old")).toEqual([]);
      expect(following.mostAtOnce()).toBe(1);
    },
    300_000,
  );
});
