// Types for the release manifest preparation (OTRK-11, copied from opum-core OCORE-17).
export const RELEASE_VERSION: RegExp;
export function prepareReleaseManifest(
  manifest: Record<string, unknown>,
  version: string,
): Record<string, unknown>;
export function prepareVersionSource(source: string, version: string): string;
