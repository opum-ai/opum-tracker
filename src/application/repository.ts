import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

/**
 * The repository's display name: `name` from `<dataDirectory>/workspace.toml`
 * (`.quest/workspace.toml` or `.opum/tasks/workspace.toml`), falling back to the
 * directory basename. Only the one key is read; this is not a TOML parser.
 */
export async function readRepositoryName(
  root: string,
  dataDirectory: string,
): Promise<string> {
  try {
    const toml = await readFile(join(root, dataDirectory, "workspace.toml"), {
      encoding: "utf8",
    });
    // N6: `name` is a top-level key; a `name` inside a [table] is not this one.
    const tableStart = toml.search(/^\s*\[/m);
    const preamble = tableStart === -1 ? toml : toml.slice(0, tableStart);
    const match = /^\s*name\s*=\s*"((?:[^"\\]|\\.)*)"/m.exec(preamble);
    const name = match?.[1];
    if (name !== undefined && name !== "") return name;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  return basename(root);
}
