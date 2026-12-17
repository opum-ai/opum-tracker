# First-publication reservation stubs

`0.0.0` packages that reserve Opum Tracker's npm name before the first `1.0.0`
release candidate is staged (DEC-325 option A; ruling-batch-2026-12-17-2145Z
item 2). A package's first publish sets `latest` whatever dist-tag is used, so
without a prior release the promotion tool refuses the rc as a prerelease
prior, or leaves the rc on `latest` for a held launch.

| directory | package name |
| --- | --- |
| `tracker/` | `@opum-ai/tracker` (bin prints the reservation notice and exits 1) |

Tracker's release set is the single package `@opum-ai/tracker`; it has no
platform packages. If the set ever grows, the platform rows are added to the
packer's `STUBS` table and to this table; the packer needs no code change.

Tarballs are build artefacts and are not committed. Pack them, verify their
hashes and print the exact operator commands with:

```
node scripts/pack-first-publication-stubs.mjs
```

The procedure the operator follows on 18 December is
[docs/runbooks/first-publication-stubs-for-the-opum-tracker-npm-name.md](../../../docs/runbooks/first-publication-stubs-for-the-opum-tracker-npm-name.md).
