// OTRK-11: tests for the release scripts copied from opum-core's DEC-331 route
// and adapted for @opum-ai/tracker. They exercise the pure decisions the
// workflows delegate to these scripts, both the accepting and the refusing
// direction for each, with no registry, token, runner or network.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { npmStagePresent } from "../scripts/assert-npm-stage.mjs";
import {
  buildCandidateReceipt,
  candidateFilename,
  sha512Integrity,
  workflowPathFromRef,
} from "../scripts/candidate-receipt.mjs";
import {
  bindCandidateManifest,
  readCandidateTarball,
} from "../scripts/candidate-tarball.mjs";
import {
  CANDIDATE_STAGE_STEP_NAME,
  PACKAGE_JOB_NAME,
  declarationProblems,
} from "../scripts/check-candidate-declaration.mjs";
import {
  EXPECTED_FILES,
  assertFileList,
  assertManifest,
} from "../scripts/check-package.mjs";
import { isolateNpmEnv } from "../scripts/npm-env.mjs";
import {
  prepareReleaseManifest,
  prepareVersionSource,
} from "../scripts/prepare-release-manifest.mjs";
import { runProofProblems, selectRun } from "../scripts/prove-run.mjs";
import {
  PUBLISH_JOB_NAME,
  publishJobProblems,
  stagingRunProblems,
} from "../scripts/prove-staging-run.mjs";
import {
  checkEnvironmentPolicy,
  checkInputs,
  checkNotStaged,
  checkTarballManifest,
  escapeCommand,
  planRelease,
} from "../scripts/release-plan.mjs";
import {
  ALLOWED_DEPENDENCIES,
  assertBunRuntime,
  assertPackedTree,
  declaredDependencies,
  filesUnder,
  importSpecifiersOf,
  isAllowedSpecifier,
  linkPackedDependencies,
  runPackedBin,
  scanPackedTree,
  verifyPackedBin,
  verifyPackedTarball,
} from "../scripts/smoke-packed.mjs";
import {
  CONTROL,
  REFUSAL,
  SLSA_PREDICATE_TYPE,
  checkBinding,
  purlFor,
  registryUrls,
  sriToHex,
  verify,
} from "../scripts/verify-attestation.mjs";
import {
  CANDIDATE_WORKFLOW_PATH,
  candidateRunProblems,
  candidateStagingProblems,
  reachableProblems,
} from "../scripts/verify-candidate.mjs";
import {
  RELEASE_PACKAGE as RECEIPT_PACKAGE,
  RELEASE_REPOSITORY as RECEIPT_REPOSITORY,
  releaseReceiptProblems,
  verifyReleaseReceipt,
} from "../scripts/verify-release-receipt.mjs";
import { manifestBytes, packTarball } from "./helpers/tarball.ts";

const REPO = "opum-ai/opum-tracker";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const VALID_SHA512 = `sha512-${"A".repeat(86)}==`;

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function validManifest(overrides: Record<string, unknown> = {}) {
  return {
    name: "@opum-ai/tracker",
    version: "1.0.0",
    private: true,
    publishConfig: { access: "public" },
    bin: { "opum-tracker": "./bin/opum-tracker.cjs" },
    engines: { bun: ">=1.3.14" },
    license: "MIT",
    repository: {
      type: "git",
      url: "git+https://github.com/opum-ai/opum-tracker.git",
    },
    files: ["bin/", "src/", "LICENSE", "README.md"],
    ...overrides,
  };
}

function releaseManifest(overrides: Record<string, unknown> = {}) {
  const { private: _private, ...rest } = validManifest();
  return { ...rest, ...overrides };
}

function digest(bytes: string): { integrity: string; hex: string } {
  return {
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    hex: createHash("sha512").update(bytes).digest("hex"),
  };
}

function slsaDocument(input: {
  repository: string;
  commit: string;
  spec: string;
  digestHex: string;
}) {
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    predicateType: SLSA_PREDICATE_TYPE,
    subject: [
      {
        name: purlFor(input.spec),
        digest: { sha512: input.digestHex },
      },
    ],
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: { repository: `https://github.com/${input.repository}` },
        },
        resolvedDependencies: [{ digest: { gitCommit: input.commit } }],
      },
    },
  };
  return {
    attestations: [
      {
        predicateType: SLSA_PREDICATE_TYPE,
        bundle: {
          dsseEnvelope: {
            payload: Buffer.from(JSON.stringify(statement), "utf8").toString(
              "base64",
            ),
          },
        },
      },
    ],
  };
}

function candidateFixture(): {
  dir: string;
  tarball: string;
  receipt: ReturnType<typeof buildCandidateReceipt>;
  integrity: string;
} {
  const dir = tempDir("tracker-candidate-");
  const bytes = packTarball({
    "package.json": manifestBytes("@opum-ai/tracker", "1.0.0"),
    LICENSE: "MIT\n",
  });
  const tarball = join(dir, candidateFilename("@opum-ai/tracker", "1.0.0"));
  writeFileSync(tarball, bytes);
  const integrity = sha512Integrity(bytes);
  const receipt = buildCandidateReceipt({
    repository: REPO,
    workflowRef: `${REPO}/.github/workflows/release.yml@refs/heads/main`,
    runId: "55",
    runAttempt: "1",
    ref: "refs/heads/main",
    sha: SHA,
    name: "@opum-ai/tracker",
    version: "1.0.0",
    tarball,
    integrity,
    attestationId: "123456",
    rc: "1",
  });
  return { dir, tarball, receipt, integrity };
}

test("prepareReleaseManifest removes private and sets the release version", () => {
  const next = prepareReleaseManifest(validManifest(), "1.0.0");
  expect("private" in next).toBe(false);
  expect(next.version).toBe("1.0.0");
  expect(
    prepareReleaseManifest(validManifest({ version: "0.1.0" }), "1.0.0-rc.2")
      .version,
  ).toBe("1.0.0-rc.2");
  for (const bad of [
    "1.0.1",
    "2.0.0",
    "1.0.0-rc.0",
    "1.0.0-beta.1",
    "",
    undefined,
  ])
    expect(() =>
      prepareReleaseManifest(validManifest(), bad as string),
    ).toThrow();
});

test("prepareVersionSource sets src/version.ts and refuses a missing line", () => {
  const source = 'export const VERSION = "0.1.0";\n';
  expect(prepareVersionSource(source, "1.0.0")).toBe(
    'export const VERSION = "1.0.0";\n',
  );
  expect(() =>
    prepareVersionSource("export const OTHER = 1;\n", "1.0.0"),
  ).toThrow();
  expect(() => prepareVersionSource(source, "9.9.9")).toThrow();
  const real = readFileSync(
    join(import.meta.dir, "..", "src", "version.ts"),
    "utf8",
  );
  expect(prepareVersionSource(real, "1.0.0")).toContain(
    'export const VERSION = "1.0.0";',
  );
});

test("assertManifest accepts dev and release tracker manifests and refuses drift", () => {
  expect(() => assertManifest(validManifest())).not.toThrow();
  expect(() =>
    assertManifest(releaseManifest(), { release: "1.0.0" }),
  ).not.toThrow();
  expect(() => assertManifest(validManifest({ private: false }))).toThrow();
  expect(() =>
    assertManifest(releaseManifest({ private: true }), { release: "1.0.0" }),
  ).toThrow();
  expect(() =>
    assertManifest(releaseManifest(), { release: "1.0.0-rc.1" }),
  ).toThrow();
  expect(() =>
    assertManifest(releaseManifest({ name: "@opum-ai/core" }), {
      release: "1.0.0",
    }),
  ).toThrow();
  expect(() =>
    assertManifest(releaseManifest({ files: ["bin/"] }), { release: "1.0.0" }),
  ).toThrow();
});

test("EXPECTED_FILES is the exact packed set of the repository's shipped sources", () => {
  const root = join(import.meta.dir, "..");
  const files: string[] = ["LICENSE", "README.md", "package.json"];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path.slice(root.length + 1));
    }
  };
  walk(join(root, "bin"));
  walk(join(root, "src"));
  expect([...EXPECTED_FILES].sort()).toEqual(files.sort());
  expect(() => assertFileList([...EXPECTED_FILES])).not.toThrow();
  expect(() =>
    assertFileList([...EXPECTED_FILES, "test/cli.test.ts"]),
  ).toThrow();
  expect(() => assertFileList(EXPECTED_FILES.slice(1))).toThrow();
});

test("runProofProblems and selectRun: push success proves, pull_request does not", () => {
  const run = {
    id: 9,
    path: ".github/workflows/ci.yml",
    event: "push",
    status: "completed",
    conclusion: "success",
    head_sha: SHA,
    head_repository: { full_name: REPO },
    created_at: "2026-12-17T00:00:00Z",
  };
  const expectations = {
    path: ".github/workflows/ci.yml",
    events: ["push"],
    headRepository: REPO,
    headSha: SHA,
  };
  expect(runProofProblems(run, expectations)).toEqual([]);
  expect(
    runProofProblems({ ...run, event: "pull_request" }, expectations).join(" "),
  ).toContain("pull_request");
  expect(
    runProofProblems(
      { ...run, path: ".github/workflows/other.yml" },
      expectations,
    ),
  ).not.toEqual([]);
  expect(
    runProofProblems(
      { ...run, head_repository: { full_name: "x/y" } },
      expectations,
    ),
  ).not.toEqual([]);
  expect(
    runProofProblems({ ...run, head_sha: "0".repeat(40) }, expectations),
  ).not.toEqual([]);
  expect(
    runProofProblems({ ...run, conclusion: "failure" }, expectations),
  ).not.toEqual([]);
  expect(runProofProblems(null, expectations).length).toBe(1);
  const older = { ...run, id: 1, created_at: "2026-12-16T00:00:00Z" };
  const selected = selectRun([older, run], expectations);
  expect(selected.chosen?.id).toBe(9);
  expect(
    selectRun([{ ...run, event: "pull_request" }], expectations).chosen,
  ).toBeNull();
});

test("stagingRunProblems requires a successful publish job, not just a green run", () => {
  const run = {
    id: 123,
    path: ".github/workflows/release.yml@refs/heads/main",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    head_sha: SHA,
    head_branch: "main",
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
  };
  const jobs = {
    total_count: 1,
    jobs: [{ name: PUBLISH_JOB_NAME, conclusion: "success" }],
  };
  expect(
    stagingRunProblems(run, { runId: "123", repository: REPO, jobs }),
  ).toEqual([]);
  const candidateJobs = {
    total_count: 1,
    jobs: [{ name: PUBLISH_JOB_NAME, conclusion: "skipped" }],
  };
  expect(
    stagingRunProblems(run, {
      runId: "123",
      repository: REPO,
      jobs: candidateJobs,
    }).join(" "),
  ).toContain("skipped");
  expect(
    publishJobProblems({
      total_count: 2,
      jobs: [{ name: PUBLISH_JOB_NAME, conclusion: "success" }],
    }).length,
  ).toBe(1);
  expect(
    stagingRunProblems(run, { runId: "124", repository: REPO, jobs }).length,
  ).toBeGreaterThan(0);
});

test("declarationProblems cross-checks candidate_run_id against the staging run's jobs", () => {
  const jobs = (conclusion: string) => ({
    jobs: [
      {
        name: PACKAGE_JOB_NAME,
        steps: [{ name: CANDIDATE_STAGE_STEP_NAME, conclusion }],
      },
    ],
  });
  expect(
    declarationProblems(jobs("success"), { candidateRunId: "42" }),
  ).toEqual({
    problems: [],
    declared: true,
  });
  expect(declarationProblems(jobs("skipped"), { candidateRunId: "" })).toEqual({
    problems: [],
    declared: false,
  });
  expect(
    declarationProblems(jobs("success"), { candidateRunId: "" }).problems
      .length,
  ).toBe(1);
  expect(
    declarationProblems(jobs("skipped"), { candidateRunId: "42" }).problems
      .length,
  ).toBe(1);
  expect(
    declarationProblems({ jobs: [] }, { candidateRunId: "" }).problems.length,
  ).toBe(1);
});

test("candidate receipt binds name, version, filename, integrity and workflow path", () => {
  const fixture = candidateFixture();
  try {
    expect(fixture.receipt.tarballs[0]?.name).toBe("@opum-ai/tracker");
    expect(fixture.receipt.tarballs[0]?.filename).toBe(
      "opum-ai-tracker-1.0.0.tgz",
    );
    expect(fixture.receipt.rc).toBe(1);
    expect(fixture.receipt.workflow).toBe(".github/workflows/release.yml");
    const { manifest, entries } = readCandidateTarball(
      readFileSync(fixture.tarball),
    );
    expect(manifest.name).toBe("@opum-ai/tracker");
    expect(entries.map((entry) => entry.name).sort()).toEqual([
      "package/LICENSE",
      "package/package.json",
    ]);
    expect(() =>
      bindCandidateManifest(manifest, {
        name: "@opum-ai/core",
        version: "1.0.0",
        filename: "opum-ai-tracker-1.0.0.tgz",
      }),
    ).toThrow();
    expect(
      workflowPathFromRef(
        REPO,
        `${REPO}/.github/workflows/release.yml@refs/heads/main`,
      ),
    ).toBe(".github/workflows/release.yml");
    expect(() =>
      workflowPathFromRef(REPO, `${REPO}/release@refs/heads/main`),
    ).toThrow();
    expect(() =>
      buildCandidateReceipt({
        repository: REPO,
        workflowRef: `${REPO}/.github/workflows/release.yml@refs/heads/main`,
        runId: "55",
        runAttempt: "1",
        ref: "refs/heads/main",
        sha: SHA,
        name: "@opum-ai/tracker",
        version: "1.0.0",
        tarball: fixture.tarball,
        integrity: VALID_SHA512,
        attestationId: "123456",
        rc: "1",
      }),
    ).toThrow();
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("candidateStagingProblems accepts the stored bytes and refuses rc, extra files and tampering", () => {
  const fixture = candidateFixture();
  try {
    const input = {
      tarball: fixture.tarball,
      repository: REPO,
      runId: "55",
      sha: SHA,
      version: "1.0.0",
    };
    expect(candidateStagingProblems(fixture.receipt, input)).toEqual([]);
    expect(
      candidateStagingProblems(fixture.receipt, {
        ...input,
        version: "1.0.0-rc.1",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      candidateStagingProblems(fixture.receipt, {
        ...input,
        repository: "opum-ai/opum-core",
      }).length,
    ).toBeGreaterThan(0);
    const tampered = {
      ...fixture.receipt,
      tarballs: [{ ...fixture.receipt.tarballs[0], name: "@opum-ai/core" }],
    };
    expect(candidateStagingProblems(tampered, input).length).toBeGreaterThan(0);
    writeFileSync(join(fixture.dir, "extra.txt"), "x");
    expect(
      candidateStagingProblems(fixture.receipt, input).length,
    ).toBeGreaterThan(0);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("candidateRunProblems and reachableProblems refuse a wrong run or non-ancestor", () => {
  const { receipt } = candidateFixture();
  const run = {
    id: 55,
    path: CANDIDATE_WORKFLOW_PATH,
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    head_sha: SHA,
    head_branch: "main",
    run_attempt: 1,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
  };
  expect(candidateRunProblems(run, { repository: REPO, receipt })).toEqual([]);
  expect(
    candidateRunProblems(
      { ...run, event: "push" },
      { repository: REPO, receipt },
    ).length,
  ).toBeGreaterThan(0);
  expect(
    candidateRunProblems(
      { ...run, head_branch: "dev" },
      { repository: REPO, receipt },
    ).length,
  ).toBeGreaterThan(0);
  expect(reachableProblems(SHA, "HEAD", () => 0)).toEqual([]);
  expect(reachableProblems(SHA, "HEAD", () => 1).length).toBe(1);
  expect(reachableProblems(SHA, "HEAD", () => null).length).toBe(1);
  expect(reachableProblems("bad", "HEAD", () => 0).length).toBe(1);
});

test("release-plan inputs, registry plan, staged list, tarball manifest and environment policy", () => {
  expect(() =>
    checkInputs({
      version: "1.0.0",
      tag: "release-candidate",
      provenSha: SHA,
      sha512: VALID_SHA512,
    }),
  ).not.toThrow();
  expect(() =>
    checkInputs({
      version: "1.0.0",
      tag: "beta",
      provenSha: SHA,
      sha512: VALID_SHA512,
    }),
  ).toThrow();
  expect(() =>
    checkInputs({
      version: "1.0.0",
      tag: "latest",
      provenSha: "xyz",
      sha512: VALID_SHA512,
    }),
  ).toThrow();

  expect(() =>
    planRelease({
      version: "1.0.0-rc.1",
      tag: "release-candidate",
      status: 200,
      distTags: { latest: "0.0.0" },
    }),
  ).not.toThrow();
  expect(() =>
    planRelease({
      version: "1.0.0",
      tag: "release-candidate",
      status: 200,
      distTags: { latest: "0.0.0" },
    }),
  ).toThrow();
  expect(() =>
    planRelease({
      version: "1.0.0-rc.1",
      tag: "latest",
      status: 200,
      distTags: { latest: "0.0.0" },
    }),
  ).toThrow();
  expect(() =>
    planRelease({
      version: "1.0.0",
      tag: "release-candidate",
      status: 404,
      distTags: null,
    }),
  ).toThrow();
  expect(() =>
    planRelease({
      version: "1.0.0",
      tag: "release-candidate",
      status: 200,
      distTags: {},
    }),
  ).toThrow();
  expect(() =>
    planRelease({
      version: "1.0.0-rc.1",
      tag: "release-candidate",
      status: 200,
      distTags: { latest: "0.0.0", rc: "1.0.0-rc.1" },
    }),
  ).toThrow();

  expect(() => checkNotStaged([], "1.0.0")).not.toThrow();
  expect(() => checkNotStaged([{ version: "1.0.0" }], "1.0.0")).toThrow();
  expect(() => checkNotStaged([{ nope: true }], "1.0.0")).toThrow();

  expect(() => checkTarballManifest(releaseManifest(), "1.0.0")).not.toThrow();
  expect(() => checkTarballManifest(validManifest(), "1.0.0")).toThrow();

  const good = {
    status: 200,
    policy: { deployment_branch_policy: { custom_branch_policies: true } },
    branchesStatus: 200,
    branches: {
      total_count: 1,
      branch_policies: [{ name: "main", type: "branch" }],
    },
  };
  expect(() => checkEnvironmentPolicy(good)).not.toThrow();
  expect(() =>
    checkEnvironmentPolicy({
      ...good,
      branches: {
        total_count: 2,
        branch_policies: [
          { name: "main", type: "branch" },
          { name: "dev", type: "branch" },
        ],
      },
    }),
  ).toThrow();
  expect(() =>
    checkEnvironmentPolicy({ ...good, status: 404, policy: null }),
  ).toThrow();
  expect(() =>
    checkEnvironmentPolicy({ ...good, status: 403, policy: null }),
  ).toThrow();
  expect(() =>
    checkEnvironmentPolicy({
      ...good,
      policy: { deployment_branch_policy: { custom_branch_policies: false } },
    }),
  ).toThrow();
  expect(escapeCommand("a%b\nc")).toBe("a%25b%0Ac");
});

test("verify-attestation binds the tracker release to its repository and commit, with lore 0.6.0 as control", async () => {
  const releaseDigest = digest("release-bytes");
  const controlDigest = digest("control-bytes");
  const releaseSpec = "@opum-ai/tracker@1.0.0";
  const releaseUrls = registryUrls(releaseSpec);
  const controlUrls = registryUrls(CONTROL.spec);
  expect(releaseUrls).not.toBeNull();
  expect(controlUrls).not.toBeNull();
  expect(purlFor(releaseSpec)).toBe("pkg:npm/%40opum-ai/tracker@1.0.0");
  expect(purlFor("bad")).toBeNull();
  expect(sriToHex(releaseDigest.integrity)).toBe(releaseDigest.hex);
  expect(sriToHex("sha512-notbase64")).toBeNull();

  const releaseDoc = slsaDocument({
    repository: RECEIPT_REPOSITORY,
    commit: SHA,
    spec: releaseSpec,
    digestHex: releaseDigest.hex,
  });
  const controlDoc = slsaDocument({
    repository: CONTROL.repository,
    commit: CONTROL.commit,
    spec: CONTROL.spec,
    digestHex: controlDigest.hex,
  });
  const fetchJson = async (url: string) => {
    if (url === releaseUrls!.version)
      return {
        dist: {
          integrity: releaseDigest.integrity,
          attestations: { url: releaseUrls!.attestation },
        },
      };
    if (url === releaseUrls!.attestation) return releaseDoc;
    if (url === controlUrls!.version)
      return {
        dist: {
          integrity: controlDigest.integrity,
          attestations: { url: controlUrls!.attestation },
        },
      };
    if (url === controlUrls!.attestation) return controlDoc;
    throw new Error(`unexpected url ${url}`);
  };

  expect(RECEIPT_PACKAGE).toBe("@opum-ai/tracker");
  expect(RECEIPT_REPOSITORY).toBe(REPO);
  expect(
    checkBinding({
      document: releaseDoc,
      expectedRepository: REPO,
      expectedCommit: SHA,
      spec: releaseSpec,
      expectedIntegrity: releaseDigest.integrity,
    }),
  ).toEqual({ ok: true });
  expect(
    checkBinding({
      document: releaseDoc,
      expectedRepository: REPO,
      expectedCommit: SHA,
      spec: releaseSpec,
      expectedIntegrity: releaseDigest.integrity,
    }).ok,
  ).toBe(true);
  const wrongRepo = checkBinding({
    document: releaseDoc,
    expectedRepository: "opum-ai/opum-core",
    expectedCommit: SHA,
    spec: releaseSpec,
    expectedIntegrity: releaseDigest.integrity,
  });
  expect(wrongRepo.ok).toBe(false);
  if (!wrongRepo.ok) expect(wrongRepo.refusal).toBe(REFUSAL.REPOSITORY);
  const wrongCommit = checkBinding({
    document: releaseDoc,
    expectedRepository: REPO,
    expectedCommit: "0".repeat(40),
    spec: releaseSpec,
    expectedIntegrity: releaseDigest.integrity,
  });
  expect(wrongCommit.ok).toBe(false);
  if (!wrongCommit.ok) expect(wrongCommit.refusal).toBe(REFUSAL.COMMIT);
  const noAttestation = checkBinding({
    document: { attestations: [] },
    expectedRepository: REPO,
    expectedCommit: SHA,
    spec: releaseSpec,
    expectedIntegrity: releaseDigest.integrity,
  });
  expect(noAttestation.ok).toBe(false);
  if (!noAttestation.ok)
    expect(noAttestation.refusal).toBe(REFUSAL.NO_ATTESTATION);

  const ok = await verify({ releaseSpec, provenSha: SHA, fetchJson });
  expect(ok.code).toBe(0);
  expect(ok.lines.join("\n")).toContain("positive control bound");

  const badRelease = await verify({
    releaseSpec,
    provenSha: SHA,
    fetchJson: async (url) =>
      url === releaseUrls!.version
        ? {
            dist: {
              integrity: releaseDigest.integrity,
              attestations: { url: releaseUrls!.attestation },
            },
          }
        : url === releaseUrls!.attestation
          ? slsaDocument({
              repository: REPO,
              commit: "f".repeat(40),
              spec: releaseSpec,
              digestHex: releaseDigest.hex,
            })
          : fetchJson(url),
  });
  expect(badRelease.code).toBe(1);
  expect(badRelease.lines.join("\n")).toContain("[commit]");

  const neutered = await verify({
    releaseSpec,
    provenSha: SHA,
    fetchJson,
    bindingCheck: () => ({ ok: true }),
  });
  expect(neutered.code).toBe(1);
  expect(neutered.lines.join("\n")).toContain("negative control");

  expect(
    (
      await verify({
        releaseSpec: "@opum-ai/core@1.0.0",
        provenSha: SHA,
        fetchJson,
      })
    ).code,
  ).toBe(2);
});

test("verify-release-receipt requires the qualifying 1.0.0 receipt whose integrity is the served one", async () => {
  const fixture = candidateFixture();
  try {
    expect(
      releaseReceiptProblems(fixture.receipt, {
        spec: "@opum-ai/tracker@1.0.0",
        servedIntegrity: fixture.integrity,
        candidateRunId: "55",
      }),
    ).toEqual([]);
    expect(
      releaseReceiptProblems(fixture.receipt, {
        spec: "@opum-ai/tracker@1.0.0",
        servedIntegrity: VALID_SHA512,
        candidateRunId: "55",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      releaseReceiptProblems(fixture.receipt, {
        spec: "@opum-ai/core@1.0.0",
        servedIntegrity: fixture.integrity,
        candidateRunId: "55",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      releaseReceiptProblems(fixture.receipt, {
        spec: "@opum-ai/tracker@1.0.0",
        servedIntegrity: fixture.integrity,
        candidateRunId: "56",
      }).length,
    ).toBeGreaterThan(0);

    const urls = registryUrls("@opum-ai/tracker@1.0.0")!;
    const fetchJson = async (url: string) => {
      if (url === urls.version)
        return {
          dist: {
            integrity: fixture.integrity,
            attestations: { url: urls.attestation },
          },
        };
      if (url === urls.attestation) return {};
      throw new Error(`unexpected url ${url}`);
    };
    const result = await verifyReleaseReceipt({
      receipt: fixture.receipt,
      spec: "@opum-ai/tracker@1.0.0",
      candidateRunId: "55",
      fetchJson,
    });
    expect(result.code).toBe(0);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("prepare-release-manifest.mjs CLI writes package.json and src/version.ts in its own copy", () => {
  const work = tempDir("tracker-prepare-");
  try {
    mkdirSync(join(work, "scripts"), { recursive: true });
    mkdirSync(join(work, "src"), { recursive: true });
    for (const name of ["prepare-release-manifest.mjs", "is-main.mjs"]) {
      writeFileSync(
        join(work, "scripts", name),
        readFileSync(join(import.meta.dir, "..", "scripts", name), "utf8"),
      );
    }
    writeFileSync(
      join(work, "package.json"),
      JSON.stringify({ ...validManifest(), version: "0.1.0" }, null, 2),
    );
    writeFileSync(
      join(work, "src", "version.ts"),
      'export const VERSION = "0.1.0";\n',
    );
    const result = spawnSync(
      process.execPath,
      [join(work, "scripts", "prepare-release-manifest.mjs"), "1.0.0"],
      { cwd: work, encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    const manifest = JSON.parse(
      readFileSync(join(work, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(manifest.version).toBe("1.0.0");
    expect("private" in manifest).toBe(false);
    expect(readFileSync(join(work, "src", "version.ts"), "utf8")).toBe(
      'export const VERSION = "1.0.0";\n',
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("assert-npm-stage proves the npm stage command by presence", () => {
  const dir = tempDir("tracker-npm-stage-");
  try {
    const good = join(dir, "npm-good");
    writeFileSync(good, '#!/bin/sh\n[ "$1 $2 $3" = "stage publish --help" ]\n');
    chmodSync(good, 0o755);
    expect(npmStagePresent(good)).toBe(true);
    const bad = join(dir, "npm-bad");
    writeFileSync(bad, "#!/bin/sh\nexit 1\n");
    chmodSync(bad, 0o755);
    expect(npmStagePresent(bad)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("smoke-packed scans the packed tree's imports, hashbang and declared dependencies", () => {
  expect(() => assertBunRuntime()).not.toThrow();
  expect(
    importSpecifiersOf(
      'import { z } from "zod";\nimport x from "./x.ts";\nexport * from "node:fs";',
    ),
  ).toEqual(["zod", "./x.ts", "node:fs"]);
  expect(importSpecifiersOf('import "side-effect";\n')).toEqual([
    "side-effect",
  ]);
  expect(() =>
    importSpecifiersOf("const name = 'zod';\nimport(name);\n"),
  ).toThrow();
  expect(() =>
    importSpecifiersOf("const name = 'zod';\nrequire(name);\n"),
  ).toThrow();
  expect(
    importSpecifiersOf('// about from "left-pad"\nimport { z } from "zod";\n'),
  ).toEqual(["zod"]);
  for (const source of [
    'const x = eval("1");',
    'const f = Function("return 1");',
    "const c = createRequire(import.meta.url);",
    'const g = getBuiltinModule("fs");',
    "const d = dlopen;",
    "const l = _load;",
    "const r = require;",
  ])
    expect(() => importSpecifiersOf(source)).toThrow(
      /reference the scan cannot classify/,
    );
  expect(() => importSpecifiersOf('import x = require("zod");\n')).toThrow(
    /import = declaration/,
  );
  expect(() => importSpecifiersOf("const = ;\n")).toThrow(/parse error/);
  const deps = { zod: "4.4.3" };
  expect(
    isAllowedSpecifier("./x.ts", "/p/package/src/a.ts", "/p/package", deps),
  ).toBe(true);
  expect(
    isAllowedSpecifier(
      "../../outside.ts",
      "/p/package/src/a.ts",
      "/p/package",
      deps,
    ),
  ).toBe(false);
  expect(
    isAllowedSpecifier(
      "node:fs/promises",
      "/p/package/src/a.ts",
      "/p/package",
      deps,
    ),
  ).toBe(true);
  expect(
    isAllowedSpecifier("zod", "/p/package/src/a.ts", "/p/package", deps),
  ).toBe(true);
  expect(
    isAllowedSpecifier("left-pad", "/p/package/src/a.ts", "/p/package", deps),
  ).toBe(false);

  const dir = tempDir("tracker-pack-");
  try {
    mkdirSync(join(dir, "bin"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@opum-ai/tracker",
        version: "1.0.0",
        dependencies: deps,
      }),
    );
    writeFileSync(
      join(dir, "bin", "opum-tracker.ts"),
      '#!/usr/bin/env bun\nimport { z } from "zod";\n',
    );
    writeFileSync(
      join(dir, "bin", "opum-tracker.cjs"),
      '#!/usr/bin/env node\nconst { spawn } = require("node:child_process");\n',
    );
    writeFileSync(join(dir, "bin", "empty-bunfig.toml"), "");
    writeFileSync(
      join(dir, "src", "a.ts"),
      'import { z } from "zod";\nexport const x = 1;\n',
    );
    expect(scanPackedTree(dir)).toBe(3);

    writeFileSync(join(dir, "src", "a.ts"), 'import "left-pad";\n');
    expect(() => scanPackedTree(dir)).toThrow();
    writeFileSync(
      join(dir, "src", "a.ts"),
      "const name = 'zod';\nawait import(name);\n",
    );
    expect(() => scanPackedTree(dir)).toThrow();
    writeFileSync(
      join(dir, "src", "a.ts"),
      "const name = 'zod';\nrequire(name);\n",
    );
    expect(() => scanPackedTree(dir)).toThrow();
    writeFileSync(join(dir, "src", "a.ts"), "require('zod');\n");
    expect(() => scanPackedTree(dir)).toThrow(/only in bin\/opum-tracker\.cjs/);
    writeFileSync(
      join(dir, "src", "a.ts"),
      '// about from "left-pad"\nimport { z } from "zod";\n',
    );
    expect(scanPackedTree(dir)).toBe(3);
    for (const field of [
      "optionalDependencies",
      "peerDependencies",
      "bundledDependencies",
    ]) {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "@opum-ai/tracker",
          version: "1.0.0",
          dependencies: deps,
          [field]: { "left-pad": "1.0.0" },
        }),
      );
      expect(() => scanPackedTree(dir)).toThrow();
    }
    expect(() => declaredDependencies({ dependencies: "zod" })).toThrow();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@opum-ai/tracker",
        version: "1.0.0",
        dependencies: deps,
      }),
    );

    writeFileSync(join(dir, "src", "a.ts"), 'import { z } from "left-pad";\n');
    expect(() => scanPackedTree(dir)).toThrow();
    writeFileSync(join(dir, "src", "a.ts"), 'import { z } from "zod";\n');
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@opum-ai/tracker",
        version: "1.0.0",
        dependencies: { ...deps, evil: "1.0.0" },
      }),
    );
    expect(() => scanPackedTree(dir)).toThrow();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@opum-ai/tracker",
        version: "1.0.0",
        dependencies: deps,
      }),
    );

    writeFileSync(
      join(dir, "bin", "opum-tracker.cjs"),
      '#!/usr/bin/env node\nrequire("node:fs");\nrequire("zod");\n',
    );
    expect(() => scanPackedTree(dir)).toThrow(/only node: builtins/);
    writeFileSync(
      join(dir, "bin", "opum-tracker.cjs"),
      '#!/usr/bin/env node\nrequire("./a");\n',
    );
    expect(() => scanPackedTree(dir)).toThrow(/only node: builtins/);
    writeFileSync(
      join(dir, "bin", "opum-tracker.cjs"),
      '#!/usr/bin/env node\nconst name = "node:fs";\nrequire(name);\n',
    );
    expect(() => scanPackedTree(dir)).toThrow(/non-literal require/);
    writeFileSync(
      join(dir, "bin", "opum-tracker.cjs"),
      '#!/usr/bin/env node\nconst fs = require("node:fs");\n',
    );
    expect(scanPackedTree(dir)).toBe(3);
    writeFileSync(join(dir, "bin", "opum-tracker.cjs"), "#!/usr/bin/env bun\n");
    expect(() => scanPackedTree(dir)).toThrow(/opum-tracker\.cjs/);
    writeFileSync(
      join(dir, "bin", "opum-tracker.cjs"),
      '#!/usr/bin/env node\nconst fs = require("node:fs");\n',
    );
    writeFileSync(join(dir, "bin", "opum-tracker.ts"), "#!/usr/bin/env node\n");
    expect(() => scanPackedTree(dir)).toThrow(/opum-tracker\.ts/);
    expect(ALLOWED_DEPENDENCIES).toEqual(["zod"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("smoke-packed links declared dependencies beside the package and checks their version", () => {
  const work = tempDir("tracker-link-");
  try {
    const pkg = join(work, "extracted", "package");
    mkdirSync(pkg, { recursive: true });
    const modules = join(work, "node_modules");
    mkdirSync(join(modules, "zod"), { recursive: true });
    writeFileSync(
      join(modules, "zod", "package.json"),
      JSON.stringify({ name: "zod", version: "4.4.3" }),
    );
    const manifest = { dependencies: { zod: "4.4.3" } };
    expect(linkPackedDependencies(pkg, modules, manifest)).toBe(1);
    expect(
      existsSync(
        join(work, "extracted", "node_modules", "zod", "package.json"),
      ),
    ).toBe(true);
    expect(() =>
      linkPackedDependencies(pkg, modules, { dependencies: { zod: "4.4.4" } }),
    ).toThrow();
    expect(() =>
      linkPackedDependencies(pkg, modules, {
        dependencies: { missing: "1.0.0" },
      }),
    ).toThrow();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("assertPackedTree accepts the exact tracker package tree", () => {
  const work = tempDir("tracker-tree-");
  try {
    const pkg = join(work, "package");
    for (const path of EXPECTED_FILES) {
      mkdirSync(dirname(join(pkg, path)), { recursive: true });
      if (path === "package.json") {
        writeFileSync(
          join(pkg, path),
          JSON.stringify({
            name: "@opum-ai/tracker",
            version: "1.0.0",
            dependencies: { zod: "4.4.3" },
          }),
        );
      } else if (path === "bin/opum-tracker.ts") {
        writeFileSync(join(pkg, path), "#!/usr/bin/env bun\nexport {};\n");
      } else if (path === "bin/opum-tracker.cjs") {
        writeFileSync(
          join(pkg, path),
          '#!/usr/bin/env node\nconst fs = require("node:fs");\n',
        );
      } else if (path === "bin/empty-bunfig.toml") {
        writeFileSync(join(pkg, path), "");
      } else {
        writeFileSync(join(pkg, path), "export {};\n");
      }
    }
    expect(assertPackedTree(pkg)).toBe(
      EXPECTED_FILES.filter((path) => /\.(c|m)?[jt]sx?$/.test(path)).length,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("every import in the repository's shipped tracker sources is allowed", () => {
  const root = join(import.meta.dir, "..");
  const deps = { zod: "4.4.3" };
  const sources = EXPECTED_FILES.filter((path) => path.endsWith(".ts"));
  expect(sources.length).toBeGreaterThan(15);
  for (const path of sources) {
    const file = join(root, path);
    for (const specifier of importSpecifiersOf(
      readFileSync(file, "utf8"),
      path,
    ))
      expect(isAllowedSpecifier(specifier, file, root, deps)).toBe(true);
  }
  const nodeStart = readFileSync(join(root, "bin", "opum-tracker.cjs"), "utf8");
  const nodeSpecifiers = importSpecifiersOf(nodeStart, "bin/opum-tracker.cjs", {
    allowLiteralRequire: true,
  });
  expect(nodeSpecifiers.length).toBeGreaterThan(0);
  for (const specifier of nodeSpecifiers)
    expect(specifier.startsWith("node:")).toBe(true);
});

test("verifyPackedTarball binds the strict reader to the extracted tree's files and sizes", () => {
  const work = tempDir("tracker-reader-");
  try {
    const bytes = packTarball({
      "package.json": manifestBytes("@opum-ai/tracker", "1.0.0"),
      LICENSE: "MIT\n",
    });
    const tarball = join(work, "opum-ai-tracker-1.0.0.tgz");
    writeFileSync(tarball, bytes);
    const pkg = join(work, "package");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      manifestBytes("@opum-ai/tracker", "1.0.0"),
    );
    writeFileSync(join(pkg, "LICENSE"), "MIT\n");
    expect(verifyPackedTarball(tarball, pkg)).toBe(2);
    writeFileSync(join(pkg, "LICENSE"), "MIT changed\n");
    expect(() => verifyPackedTarball(tarball, pkg)).toThrow();
    expect(filesUnder(pkg).sort()).toEqual(
      [join(pkg, "LICENSE"), join(pkg, "package.json")].sort(),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("verifyPackedBin runs the packed start file under Node with Bun on PATH and checks its version", () => {
  const work = tempDir("tracker-bin-");
  try {
    const pkg = join(work, "package");
    mkdirSync(join(pkg, "bin"), { recursive: true });
    writeFileSync(
      join(pkg, "bin", "opum-tracker.cjs"),
      '#!/usr/bin/env node\nconsole.log("1.0.0");\n',
    );
    const result = runPackedBin(pkg, ["--version"]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("1.0.0");
    expect(() => verifyPackedBin(pkg, "1.0.0")).not.toThrow();
    expect(() => verifyPackedBin(pkg, "2.0.0")).toThrow();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("isolateNpmEnv points the npm cache at a fresh temp directory", () => {
  const env = isolateNpmEnv({ PATH: "/bin", NPM_CONFIG_CACHE: "/bad" });
  expect(env.npm_config_update_notifier).toBe("false");
  expect(env.NPM_CONFIG_CACHE).toBeUndefined();
  expect(existsSync(env.npm_config_cache as string)).toBe(true);
});
