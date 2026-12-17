// Types for the package-content check (OTRK-11, copied from opum-core OCORE-3).
export const EXPECTED_FILES: readonly string[];
export function assertFileList(files: readonly string[]): void;
export function assertManifest(
  manifest: Record<string, unknown>,
  options?: { release?: string },
): void;
