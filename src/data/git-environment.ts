/**
 * data/git-environment.ts — the environment rules for a Git child: which
 * inherited variables would redirect it to another repository or object
 * store, and the switches that keep a read quiet. Shared by the one-off
 * release read (src/application/current-release.ts) and by the runner that
 * starts every command (src/data/run-command.ts), so both clean the same way.
 */

/** Variables that would redirect git to another repository or object store. */
export const REDIRECTING_GIT_VARIABLES: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
]);

/** `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>` are the same redirect by pair. */
export const REDIRECTING_GIT_PREFIXES = [
  "GIT_CONFIG_KEY_",
  "GIT_CONFIG_VALUE_",
] as const;

/** Windows: do not look for programs in the current folder. */
export const NO_CURRENT_FOLDER = "NoDefaultCurrentDirectoryInExePath";

/** True when the variable would redirect git. Windows takes a variable name in
 * any spelling, so there the case does not count. */
export function isRedirectingGitVariable(
  name: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const spelled = platform === "win32" ? name.toUpperCase() : name;
  return (
    REDIRECTING_GIT_VARIABLES.has(spelled) ||
    REDIRECTING_GIT_PREFIXES.some((prefix) => spelled.startsWith(prefix))
  );
}

/**
 * The child environment, built per call so an inherited GIT_DIR or
 * GIT_WORK_TREE cannot override `-C root`. Never lazily fetches a missing
 * object, never prompts on a terminal.
 */
export function gitEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const forced: Record<string, string> = {
    [NO_CURRENT_FOLDER]: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  };
  const replaced = new Set(
    Object.keys(forced).map((name) => name.toUpperCase()),
  );
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (
      value !== undefined &&
      !isRedirectingGitVariable(name, platform) &&
      name.toLowerCase() !== NO_CURRENT_FOLDER.toLowerCase() &&
      !(platform === "win32" && replaced.has(name.toUpperCase()))
    ) {
      environment[name] = value;
    }
  }
  return Object.assign(environment, forced);
}
