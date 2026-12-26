// OTRK-11: invariants of the release workflows copied from opum-core's
// DEC-331 route and adapted for @opum-ai/tracker. These are text-level gates on
// the workflow YAML (no YAML parser is a dependency of this repository): they
// pin the properties DEC-331 requires, and the names the release scripts pin
// against the workflow itself, so a rename or a mode-gating regression is a red
// test rather than a silent pass.
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  CANDIDATE_STAGE_STEP_NAME,
  PACKAGE_JOB_NAME,
} from "../scripts/check-candidate-declaration.mjs";
import { EXPECTED_FILES } from "../scripts/check-package.mjs";
import { PUBLISH_JOB_NAME } from "../scripts/prove-staging-run.mjs";

const root = join(import.meta.dirname, "..");
const release = readFileSync(
  join(root, ".github/workflows/release.yml"),
  "utf8",
);
const verifyWf = readFileSync(
  join(root, ".github/workflows/release-verify.yml"),
  "utf8",
);

function jobBlock(yaml: string, name: string): string {
  const lines = yaml.split("\n");
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start === -1) throw new Error(`job ${name} not found`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[index] ?? "")) {
      end = index;
      break;
    }
    if (/^\S/.test(lines[index] ?? "")) {
      end = index;
      break;
    }
  }
  // A comment block for the NEXT job can sit between two jobs; it is not part
  // of this job's block.
  let last = end - 1;
  while (
    last > start &&
    (/^\s*$/.test(lines[last] ?? "") || /^ {2}#/.test(lines[last] ?? ""))
  )
    last -= 1;
  return lines.slice(start, last + 1).join("\n");
}

function onBlock(yaml: string): string {
  const match = /\non:\n([\s\S]*?)\npermissions:/.exec(yaml);
  if (!match?.[1]) throw new Error("no on: block");
  return match[1];
}

function usesLines(yaml: string): string[] {
  return yaml
    .split("\n")
    .filter((line) => /^\s*-?\s*uses:/.test(line) || /^\s+uses:/.test(line));
}

test("both release workflows are workflow_dispatch only (no push, PR, tag or scheduled trigger)", () => {
  for (const yaml of [release, verifyWf]) {
    const on = onBlock(yaml);
    expect(on).toContain("workflow_dispatch:");
    const events = on
      .split("\n")
      .filter((line) => /^  [A-Za-z_]+:/.test(line))
      .map((line) => line.trim().replace(/:.*/, ""));
    expect(events).toEqual(["workflow_dispatch"]);
  }
});

test("the job sets are exactly the release route's jobs", () => {
  const jobsOf = (yaml: string) => {
    const lines = yaml.split("\n");
    const start = lines.findIndex((line) => line === "jobs:");
    const names: string[] = [];
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (/^\S/.test(line)) break;
      const match = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
      if (match?.[1]) names.push(match[1]);
    }
    return names;
  };
  expect(jobsOf(release)).toEqual([
    "gate",
    "package",
    "candidate",
    "plan",
    "publish",
    "next-step",
  ]);
  expect(jobsOf(verifyWf)).toEqual(["verify", "finalize"]);
});

test("every action use is pinned to a full commit SHA", () => {
  for (const yaml of [release, verifyWf]) {
    const uses = usesLines(yaml);
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses)
      expect(line).toMatch(
        /uses: [A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40} /,
      );
  }
});

test("default permissions are read-only and no job writes contents except release-verify finalize", () => {
  expect(release).toContain("\npermissions:\n  contents: read\n");
  expect(verifyWf).toContain("\npermissions:\n  contents: read\n");
  expect(jobBlock(verifyWf, "finalize")).toContain("contents: write");
  expect(jobBlock(verifyWf, "verify")).not.toContain("contents: write");
  for (const name of [
    "gate",
    "package",
    "candidate",
    "plan",
    "publish",
    "next-step",
  ])
    expect(jobBlock(release, name)).not.toContain("contents: write");
});

test("only the publish job holds the secret, the environment and id-token; it has no checkout", () => {
  const publish = jobBlock(release, "publish");
  expect(publish).toContain("environment: npm-release");
  expect(publish).toContain("id-token: write");
  expect(publish).toContain("secrets.NPM_STAGE_TOKEN");
  expect(publish.match(/secrets\.NPM_STAGE_TOKEN/g)?.length).toBe(2);
  expect(publish).toContain(
    "permissions:\n      contents: read\n      id-token: write",
  );
  expect(publish).toContain("runs-on: ubuntu-latest");
  expect(
    usesLines(publish).map(
      (line) => /uses: ([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@/.exec(line)?.[1],
    ),
  ).toEqual(["actions/setup-node", "actions/download-artifact"]);
  expect(publish).not.toContain("actions/checkout");
  expect(publish).not.toContain("scripts/");
  expect(publish).not.toContain("bun install");
  for (const name of ["gate", "package", "plan", "next-step"]) {
    const block = jobBlock(release, name);
    expect(block).not.toContain("secrets.");
    expect(block).not.toContain("environment:");
    expect(block).not.toContain("id-token: write");
    expect(block).toContain("runs-on: ubuntu-latest");
  }
  expect(jobBlock(release, "gate")).toContain("actions: read");
  expect(jobBlock(release, "package")).toContain("attestations: read");
  const candidate = jobBlock(release, "candidate");
  expect(candidate).toContain("id-token: write");
  expect(candidate).toContain("attestations: write");
  expect(candidate).toContain("runs-on: ubuntu-latest");
  expect(candidate).not.toContain("secrets.");
  expect(candidate).not.toContain("environment:");
  expect(candidate).not.toContain("npm stage");
  expect(verifyWf).not.toContain("secrets.");
  expect(verifyWf).not.toContain("environment:");
  expect(verifyWf).not.toContain("id-token: write");
});

test("the candidate job packs and attests but reaches no stage, publish or registry write", () => {
  const candidate = jobBlock(release, "candidate");
  expect(candidate).toContain("node scripts/smoke-packed.mjs");
  expect(candidate).toContain("prepare-release-manifest.mjs");
  expect(candidate).toContain("check-package.mjs --release");
  expect(candidate).toContain("npm pack --ignore-scripts");
  expect(candidate).toContain("attest-build-provenance");
  expect(candidate).toContain('--name "@opum-ai/tracker"');
  expect(candidate).toContain("candidate-receipt/candidate-receipt.json");
  expect(candidate).toContain("name: candidate-tarballs");
  expect(candidate).toContain("name: candidate-receipt");
  expect(candidate).toContain('test "$PROVEN" = "$GITHUB_SHA"');
  expect(candidate).toMatch(
    /npm ci --ignore-scripts\n\s+npm run typecheck\n\s+node scripts\/install-test-tools\.mjs\n\s+npm test\n\s+node scripts\/check-package\.mjs\n/,
  );
  expect(candidate).toContain("node scripts/prove-start-file.mjs");
  expect(candidate).not.toContain("npm stage");
  expect(candidate).not.toContain("NPM_STAGE_TOKEN");
  expect(candidate).not.toContain("npm-release");
});

test("release-only jobs are gated on mode == release and the candidate on mode == candidate", () => {
  for (const name of ["package", "plan", "publish", "next-step"])
    expect(jobBlock(release, name)).toContain(
      "if: needs.gate.outputs.mode == 'release'",
    );
  expect(jobBlock(release, "candidate")).toContain(
    "if: needs.gate.outputs.mode == 'candidate'",
  );
  const gate = jobBlock(release, "gate");
  expect(gate).toContain('if [[ "$REF" != "refs/heads/main" ]]');
  expect(gate).toContain('if [[ "$REF" == refs/tags/* ]]');
  expect(gate).toContain('if [[ "$REF" != refs/heads/* ]]');
  expect(gate).toContain("candidate_run_id is release-mode only");
  expect(gate).toContain("[[ $VERSION =~ ^1\\.0\\.0(-rc\\.[1-9][0-9]*)?$ ]]");
  expect(gate).toContain("prove-run.mjs");
});

test("the package job proves the tracked CI run and removes private only in its own copy", () => {
  const pkg = jobBlock(release, "package");
  expect(pkg).toContain("ref: ${{ needs.gate.outputs.proven_sha }}");
  expect(pkg).toContain('prepare-release-manifest.mjs "$VERSION"');
  expect(pkg).toContain('check-package.mjs --release "$VERSION"');
  expect(pkg).toContain("node scripts/smoke-packed.mjs");
  // OTRK-16 AC3: the release run requires the start-file proof.
  expect(pkg).toContain("node scripts/prove-start-file.mjs");
  expect(pkg).toMatch(
    /npm ci --ignore-scripts\n\s+npm run typecheck\n\s+node scripts\/install-test-tools\.mjs\n\s+npm test\n\s+node scripts\/check-package\.mjs\n/,
  );
  expect(jobBlock(release, "gate")).toContain(
    "prove-run.mjs --runs-json runs.json --path .github/workflows/ci.yml",
  );
});

test("the plan job re-proves the SHA, re-verifies the tarball and preflights the main-only environment", () => {
  const plan = jobBlock(release, "plan");
  expect(plan).toContain('test "$PROVEN" = "$GITHUB_SHA"');
  expect(plan).toContain("release-plan.mjs inputs --version");
  expect(plan).toContain("release-plan.mjs tarball");
  expect(plan).toContain("release-plan.mjs plan --version");
  expect(plan).toContain("/environments/npm-release");
  expect(plan).toContain("release-plan.mjs environment");
  expect(plan).toContain("deployment-branch-policies");
  expect(plan).not.toContain("secrets.");
  expect(plan).not.toContain("NPM_STAGE_TOKEN");
});

test("the publish job stages with the DEC-331 flags and pins npm 12.2.3 and node 22.24.0", () => {
  const publish = jobBlock(release, "publish");
  expect(publish).toContain("npm-12.2.3.tgz");
  expect(publish).toContain(
    "sha512-ovmNRRe76Jvcp1E6iOePQ6H9Zr4XMOrqgfaeGNhtRvP3XSl2Lo/a9C1N5/jRlLLrsqCem/omgGdZHpZ5a6yn1Q==",
  );
  expect(publish).toContain('node-version: "22.24.0"');
  expect(publish).toContain("cuIdSZfN8dG0BGoC0thVal765tHXNNB3Z0vGseg6EX4=");
  expect(publish).toContain("stage list @opum-ai/tracker");
  const stage = publish
    .split("\n")
    .find(
      (line) => line.includes("stage publish") && line.includes("--provenance"),
    );
  expect(stage).toBeDefined();
  expect(stage).toContain(
    'stage publish "./dl/opum-ai-tracker-${VERSION}.tgz"',
  );
  expect(stage).toContain(
    '--provenance --access public --ignore-scripts --tag "$TAG"',
  );
  expect(stage).toContain("--registry=https://registry.npmjs.org/");
  expect(stage).toContain("--@opum-ai:registry=https://registry.npmjs.org/");
  expect(publish).toContain("dl/opum-ai-tracker-${VERSION}.tgz");
});

test("job and step names the release scripts pin against are the workflow's own names", () => {
  expect(release).toContain(`name: ${PACKAGE_JOB_NAME}`);
  expect(release).toContain(`name: ${CANDIDATE_STAGE_STEP_NAME}`);
  expect(release).toContain(`name: ${PUBLISH_JOB_NAME}`);
  expect(release).toContain("name: package (at the proven SHA)");
  expect(release).toContain("name: candidate (pack only)");
  expect(release).toContain(
    "name: plan (inputs, registry plan, environment preflight; no secret)",
  );
  expect(verifyWf).toContain(
    "name: verify the approved release (no credential, no environment)",
  );
  expect(verifyWf).toContain(
    "name: finalize (create the tag at the candidate's commit and assert its peel)",
  );
});

test("the packed member set in the credential job equals check-package's EXPECTED_FILES", () => {
  const match = /const exp=\[([^\]]*)\];/.exec(release);
  expect(match).not.toBeNull();
  const listed = (match?.[1] ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/^"|"$/g, ""));
  expect(listed.sort()).toEqual(
    EXPECTED_FILES.map((file) => `package/${file}`).sort(),
  );
});

test("release-verify checks G3, cross-checks the candidate declaration and tags only after verify", () => {
  const verify = jobBlock(verifyWf, "verify");
  expect(verify).toContain('if [[ "$REF" != "refs/heads/main" ]]');
  expect(verify).toContain(
    'verify-attestation.mjs --spec "@opum-ai/tracker@$VERSION"',
  );
  expect(verify).toContain("check-candidate-declaration.mjs");
  expect(verify).toContain("verify-release-receipt.mjs");
  expect(verify).toContain("prove-staging-run.mjs");
  expect(verify).toContain('gh api "repos/$REPO/actions/runs/$RUN_ID"');
  const finalize = jobBlock(verifyWf, "finalize");
  expect(finalize).toContain("needs: verify");
  expect(finalize).toContain("ref: ${{ needs.verify.outputs.tag_sha }}");
  expect(finalize).toContain("PROVEN: ${{ needs.verify.outputs.tag_sha }}");
  expect(finalize).toContain('git tag "v$VERSION" "$PROVEN"');
  expect(finalize).toContain('git push origin "refs/tags/v$VERSION"');
  expect(finalize).toContain("peel to the bound commit");
});

test("the workflow carries tracker names, no Bun, no core package name, and the tsc build", () => {
  for (const yaml of [release, verifyWf]) {
    expect(yaml).not.toContain("@opum-ai/core");
    expect(yaml).not.toContain("opum-ai-core-");
    for (const bun of [
      "setup-bun",
      "bun install",
      "bun test",
      "bun run",
      "bun scripts",
    ])
      expect(yaml, bun).not.toContain(bun);
  }
  expect(release).toContain("npm run build");
  expect(release).toContain("opum-ai-tracker-${VERSION}.tgz");
  expect(release).toContain("opum-tracker-release-tarball");
  expect(release).not.toContain("opum-core-release-tarball");
});

// Core's DEC-331 (a8) tag description, verbatim (opum-core release.yml's tag input).
const A8_TAG_DESCRIPTION =
  "The dist-tag in release mode: release-candidate stages a 1.0.0-rc.N; latest stages the stable 1.0.0 (a stored 1.0.0 candidate, or a promotion; DEC-331 (a8)). Both refuse an absent prior latest. Ignored in candidate mode.";

test("the tag input carries Core's DEC-331 (a8) description verbatim", () => {
  const tagBlock =
    release.split("\n      tag:\n")[1]?.split("\n      candidate_run_id:")[0] ??
    "";
  expect(tagBlock).toContain(`description: "${A8_TAG_DESCRIPTION}"`);
  expect(tagBlock).toContain("type: choice");
  expect(tagBlock).toContain("- release-candidate");
  expect(tagBlock).toContain("- latest");
  expect(tagBlock).toContain("default: release-candidate");
});
