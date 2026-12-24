// Types for the packed-bytes smoke (OTRK-11, copied from opum-core OCORE-16).
import type { SpawnSyncReturns } from "node:child_process";

export const ALLOWED_DEPENDENCIES: readonly string[];
export const ALLOWED_HASHBANG: string;
export const ALLOWED_NODE_HASHBANG: string;
export function assertBunRuntime(): void;
export function resolveTypescriptPath(projectRoot?: string): string;
export function assertTypescriptUnder(
  projectRoot: string,
  resolvedPath: string,
): string;
export function filesUnder(dir: string): string[];
export function importSpecifiersOf(
  source: string,
  label?: string,
  options?: { allowLiteralRequire?: boolean },
): string[];
export function isAllowedSpecifier(
  specifier: string,
  fromFile: string,
  packageDir: string,
  dependencies: Record<string, string>,
): boolean;
export function declaredDependencies(manifest: Record<string, unknown>): Record<string, string>;
export function scanPackedTree(packageDir: string): number;
export function assertPackedTree(packageDir: string): number;
export function linkPackedDependencies(
  packageDir: string,
  sourceNodeModules: string,
  manifest: { dependencies?: Record<string, string> },
): number;
export function resolveNodeExecutable(env?: NodeJS.ProcessEnv): string | null;
export function runPackedBin(
  packageDir: string,
  args: readonly string[],
): SpawnSyncReturns<string>;
export function verifyPackedBin(packageDir: string, version: string): void;
export function verifyPackedTarball(tarball: string, packageDir: string): number;
