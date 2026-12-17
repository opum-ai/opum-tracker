---
# yaml-language-server: $schema=../../.lore/schemas/runbook.schema.json
type: Runbook
title: First-publication stub for the @opum-ai/tracker npm name
summary: How the operator publishes the 0.0.0 reservation stub so the first 1.0.0 promotion has a plain prior latest (DEC-325 option A).
status: stable
---

# First-publication stub for the @opum-ai/tracker npm name

## Purpose

Give the first `1.0.0` promotion of `@opum-ai/tracker` a plain prior `latest` to
record. A package's **first** publish sets `latest` whatever dist-tag is used,
so staging `1.0.0-rc.N` onto a name with no prior release would leave an rc on
`latest`; promotion then refuses it, because a promotion records a plain
`X.Y.Z` prior. Publishing `0.0.0` first leaves `latest` on a plain release, and
the promotion path needs no change.

This runbook prepares the operator's sitting (DEC-325 option A, accepted
2026-12-09; ruling-batch-2026-12-17-2145Z item 2: "At the 18 Dec sitting
(TOMORROW): a 0.0.0 stub staged first"). It is executed by the operator
first-party on 18 December. **Publishing is tier 3**: no agent runs these
commands, no agent logs in to npm, and no credential leaves the operator's own
session.

The stub is modelled on opum-core's `release/first-publication/stubs/core/`
and its runbook for `@opum-ai/core`.

## Prerequisites

- A clean checkout of `origin/dev` containing this runbook,
  `release/first-publication/stubs/tracker/` and
  `scripts/pack-first-publication-stubs.mjs` (OTRK-13).
- The operator's own npm login as a member of the `@opum-ai` scope. Do not hand
  an agent a token; the login is the operator's.
- Node and npm. The hash below was measured with **node v24.22.2 and npm
  12.2.1**, the versions Core's runbook records, and reproduced identically
  under node v22.23.1 and npm 10.9.8; the pack script packs the stub twice and
  checks reproducibility itself.

## Scope: one name

Tracker's release set is `@opum-ai/tracker` alone; unlike Core, Tasks and
Context it has no platform packages. This stub set is therefore one name.

The stub bin prints, and the deprecation repeats, the notice
`not released yet; install @opum-ai/tracker` (the DEC-325 option A form; the
notice names the published package the user will install).

## Steps

### 1. Pack and verify the tarball

From the repository root, pack into a directory outside the repository (tarballs
are build artefacts and are never committed):

```
node scripts/pack-first-publication-stubs.mjs --out <tarball-dir>
```

The script packs the stub **twice**, refuses if the two tarballs differ, and
compares its own hash against the integrity npm reports. Before packing it
refuses a stub that declares `dependencies`, `optionalDependencies` or any
`scripts` key, and it refuses a tarball whose file list is not exactly
`package.json`, `README.md` and `bin/opum-tracker.cjs`, so a lifecycle hook or
a stray file cannot ride the reservation. It prints the tarball path, its
`sha512` integrity and the exact commands below.

The tarball must match the recorded hash before anything is published:

| package | sha512 integrity | state |
| --- | --- | --- |
| `@opum-ai/tracker` | `sha512-u6QV6Fgisj/MWPZw4n76U80F1Zz78qZxBaHb7Yr0YPPt4am8E8Etb0MGvEINKV4AHAGAnLM5/fC6LRDYVHUhBQ==` | measured 2026-12-17 with node v24.22.2 and npm 12.2.1; two packs agreed, and node v22.23.1 / npm 10.9.8 agreed identically |

A hash that differs from this table means the tarball is not the artefact this
runbook describes: **stop and report, do not publish.**

### 2. Log in

```
npm login
```

This is the operator's own credential step. If the account requires two-factor
authentication, add `--otp <code>` to the publish below.

### 3. Publish

```
npm publish <tarball-dir>/opum-ai-tracker-0.0.0.tgz --access public --tag latest --registry=https://registry.npmjs.org/ --@opum-ai:registry=https://registry.npmjs.org/
```

**After the publish**, before doing anything else, compare the `integrity:` line
npm prints with the hash in the table above. A mismatch means the registry did
not receive the bytes this runbook describes: stop and report.

### 4. Deprecate the reserved version

The deprecation text is the notice the bin prints:

```
npm deprecate @opum-ai/tracker@0.0.0 'not released yet; install @opum-ai/tracker' --registry=https://registry.npmjs.org/ --@opum-ai:registry=https://registry.npmjs.org/
```

### 5. Verify anonymously that the published bytes are the reviewed bytes

The name must read `latest` on `0.0.0`:

```
curl -fsS 'https://registry.npmjs.org/-/package/@opum-ai%2ftracker/dist-tags'
```

Expected: `{"latest":"0.0.0"}`.

Then read back the published integrity of the reserved version and compare it
with the recorded hash:

```
npm view @opum-ai/tracker@0.0.0 dist.integrity --registry=https://registry.npmjs.org/ --@opum-ai:registry=https://registry.npmjs.org/
```

The output must equal the `sha512` in the table above. Then confirm the
deprecation text is visible:

```
npm view @opum-ai/tracker@0.0.0 deprecated --registry=https://registry.npmjs.org/ --@opum-ai:registry=https://registry.npmjs.org/
```

Record, on OTRK-13, the `dist-tags` read, the `dist.integrity` match and the
`deprecated` text. Only then is the reservation complete.

## What this does not do

- It does not change the release workflow or promotion path. The 28 December
  staging is the verification that the first `1.0.0-rc` stages with a plain
  `0.0.0` `latest` prior.
- It does not publish any product code. The only bytes published are the stub's
  manifest, README and notice bin.
- It does not unpublish anything. A registry name, once reserved, stays
  reserved; withdrawing a reservation is a new decision, not a rollback step.

## Rollback

There is none at this layer, by design. The stub is a cheap and permanent
history entry; the irreversible action is the publish itself, which is why it
sits in the operator's sitting. If the name was reserved with the wrong bytes,
report it rather than unpublishing: npm's unpublish window and the scope's
history make removal a new decision (tier 3), not a runbook step.
