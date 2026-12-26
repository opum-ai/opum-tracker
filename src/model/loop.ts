/**
 * model/loop.ts — tasks that can never become ready because of how they wait
 * for each other. Tracker finds these itself from `dependencies`, the same way
 * for every version, to say why Opum Tasks gives no ready list.
 */
import type { TaskRow } from "./records.ts";

function byNumber(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

/**
 * The task a written dependency means, as Opum Tasks reads it: an id or an
 * alias, in either case of letters. An id counts before an alias.
 */
function taskNamed(
  tasks: readonly TaskRow[],
): (written: string) => string | undefined {
  const names = new Map<string, string>();
  for (const task of tasks)
    for (const alias of task.aliases ?? [])
      names.set(alias.toLowerCase(), task.id);
  for (const task of tasks) names.set(task.id.toLowerCase(), task.id);
  return (written) => names.get(written.toLowerCase());
}

/**
 * Every group of tasks that wait for each other, also a task that waits for
 * itself: the strongly connected components of the dependencies. Ids are
 * sorted within a group, and the groups by their first id. No recursion, so a
 * long chain cannot overflow the stack.
 */
export function findLoops(
  tasks: readonly TaskRow[],
): readonly (readonly string[])[] {
  const named = taskNamed(tasks);
  const waits = new Map(
    tasks.map((task) => [
      task.id,
      task.dependencies.flatMap((written) => named(written) ?? []),
    ]),
  );
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const open: string[] = [];
  const isOpen = new Set<string>();
  const loops: string[][] = [];

  const enter = (id: string) => {
    index.set(id, index.size);
    low.set(id, index.size - 1);
    open.push(id);
    isOpen.add(id);
    return { id, next: 0 };
  };
  const lower = (id: string, value: number) => {
    if (value < (low.get(id) ?? 0)) low.set(id, value);
  };

  for (const start of waits.keys()) {
    if (index.has(start)) continue;
    const path = [enter(start)];
    for (let top = path.at(-1); top !== undefined; top = path.at(-1)) {
      const dependencies = waits.get(top.id) ?? [];
      const dependency = dependencies[top.next];
      if (dependency !== undefined) {
        top.next += 1;
        if (!index.has(dependency)) path.push(enter(dependency));
        else if (isOpen.has(dependency))
          lower(top.id, index.get(dependency) ?? 0);
        continue;
      }
      path.pop();
      const parent = path.at(-1);
      if (parent !== undefined) lower(parent.id, low.get(top.id) ?? 0);
      if (low.get(top.id) !== index.get(top.id)) continue;
      const group = open.splice(open.lastIndexOf(top.id));
      for (const id of group) isOpen.delete(id);
      if (group.length > 1 || dependencies.includes(top.id))
        loops.push(group.sort(byNumber));
    }
  }
  return loops.sort((a, b) => byNumber(a[0] ?? "", b[0] ?? ""));
}

/** The first task, by id, that waits for one that doesn't exist. */
export function findMissingDependency(
  tasks: readonly TaskRow[],
): { readonly task: string; readonly missing: string } | null {
  const named = taskNamed(tasks);
  for (const task of [...tasks].sort((a, b) => byNumber(a.id, b.id))) {
    const missing = task.dependencies.find((id) => named(id) === undefined);
    if (missing !== undefined) return { task: task.id, missing };
  }
  return null;
}
