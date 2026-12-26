// OTRK-18 test helper: no program a test started may be left running. The
// tracker starts every command in a process group of its own, so ending the
// test's own process ends none of them. A test names the folders its programs
// run from and notes the groups it saw start; this ends them by group and says
// what is still there afterwards.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";

interface Running {
  readonly pid: number;
  readonly group: number;
  readonly command: string;
}

const folders = new Set<string>();
const groups = new Set<number>();

/** A folder of one test: whatever names it on its command line is the test's. */
export function watchFolder(folder: string): void {
  folders.add(folder);
  folders.add(realpathSync(folder));
}

/** A process group a test saw start; the number of its first process. */
export function watchGroup(group: number): void {
  if (group > 1) groups.add(group);
}

function running(): readonly Running[] {
  const list = spawnSync("ps", ["-A", "-ww", "-o", "pid=,pgid=,args="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (list.status !== 0) throw new Error("the list of processes is not there");
  const found = list.stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match === null
      ? []
      : [
          {
            pid: Number(match[1]),
            group: Number(match[2]),
            command: match[3] ?? "",
          },
        ];
  });
  // Positive control: a list without this process would prove nothing.
  if (!found.some((entry) => entry.pid === process.pid))
    throw new Error("the list of processes does not hold this test");
  return found;
}

/**
 * The test's programs that run now. A group number is given out again once its
 * group is empty, so a noted group counts only while one of its members names a
 * folder of the test or the installed tools.
 */
function ours(): readonly Running[] {
  const all = running().filter((entry) => entry.pid !== process.pid);
  const named = (entry: Running): boolean =>
    [...folders].some((folder) => entry.command.includes(folder));
  const own = new Set(all.filter(named).map((entry) => entry.group));
  for (const entry of all)
    if (groups.has(entry.group) && entry.command.includes("opum-test-tools"))
      own.add(entry.group);
  return all.filter((entry) => own.has(entry.group));
}

/**
 * Ends every program of the test by its process group. Gives the command lines
 * of those still running afterwards; a test expects none.
 */
export async function endStartedPrograms(): Promise<readonly string[]> {
  if (process.platform === "win32") return [];
  const mine = running().find((entry) => entry.pid === process.pid)?.group;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const left = ours();
    if (left.length === 0) return [];
    for (const group of new Set(left.map((entry) => entry.group))) {
      // Never the group the tests themselves run in.
      if (group === mine || group <= 1) continue;
      try {
        process.kill(-group, "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  return ours().map((entry) => entry.command);
}
