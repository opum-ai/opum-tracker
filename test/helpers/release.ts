// The release as Tracker reads it: the tag asked for through the runner, then
// put together with package.json.
import {
  type CurrentRelease,
  releaseFrom,
} from "../../src/application/current-release.ts";
import { readTags } from "../../src/data/read-once.ts";
import { createRunner } from "../../src/data/run-command.ts";
import { startRuleProject } from "../../src/data/start-program.ts";

export async function readRelease(
  folder: string,
  options: { warn?: (line: string) => void } = {},
): Promise<CurrentRelease> {
  const warn = options.warn ?? ((line: string) => console.error(line));
  const runner = createRunner({
    project: await startRuleProject(folder),
    startFolder: folder,
  });
  const tags = await readTags(folder, runner);
  if (tags.warning !== null) warn(tags.warning);
  return releaseFrom(folder, tags.output, { warn });
}
