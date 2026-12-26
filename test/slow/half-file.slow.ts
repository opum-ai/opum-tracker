// OTRK-18, spec test 4: half a file for less than a second is no error; a
// lasting one is reported within 4 seconds.
import { readFileSync } from "node:fs";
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
  replaceFile,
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

describe.skipIf(process.platform === "win32")("half a file", () => {
  test.each([40, 2000] as const)(
    "with %i tasks: short is no error, lasting is reported within 4 seconds",
    async (tasks) => {
      const project = createProject({ tasks, layout: "new", seed: 62 });
      const following = follow(project);
      followed.push(following);
      const { live, views, log } = following;
      await until(() => live.current().state === "current", 30_000, "a view");

      const file = taskFile(project, "DEM-2");
      const whole = readFileSync(file, "utf8");
      const half = whole.slice(0, Math.floor(whole.length / 2));

      for (let time = 0; time < 10; time += 1) {
        replaceFile(file, half);
        await pause(700);
        replaceFile(file, whole);
        await pause(1_500 + time * 130);
      }
      await until(() => live.current().state === "current", 10_000, "quiet");
      // Positive control: Opum Tasks did see half a file.
      expect(log().filter((line) => (line.code ?? 0) !== 0)).not.toEqual([]);
      expect(
        views.filter((view) => view.state === "old" || view.reason !== null),
      ).toEqual([]);

      replaceFile(file, half);
      const took = await until(
        () => live.current().state === "old",
        4_000,
        "the report",
      );
      console.log(
        `half a file, ${tasks} tasks: reported after ${Math.round(took)} ms`,
      );
      expect(live.current().reason).toBe(
        "Opum Tasks reports an invalid record.",
      );

      replaceFile(file, whole);
      await until(() => live.current().state === "current", 10_000, "repair");
    },
    200_000,
  );
});
