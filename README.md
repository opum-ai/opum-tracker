# Opum Tracker

The free, local task tracker page for one repository (DEC-308).

Opum Tracker shows the repository it runs in as one page, with the core tabs of
the ODOC-642 prototype scoped to that repository. It reads, and never writes,
the repository's Opum Tasks records: `.opum/tasks/`, or `.quest/` while the
alias window lasts. A task change runs `opum tasks`, so Opum Tasks stays the
only writer; without it the page is read-only.

Part of the Opum rebrand (opum-ai/opum-doc DEC-305). The design of record is
section 14 of opum-doc's rebrand ADR; this repository implements it and is the
sole mutation owner of the implementation. The code lands by pull request into
`dev`.

## Status

Bootstrap only. The seed commit carried the README; the read model and the
first read-only slice (Overview and Issues) follow. Tracker prefix `OTRK`,
imported in the legacy `.quest/` layout (DEC-317 Q9).

## Development

Bun, pinned by `.bun-version`.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run lint
bun test
```

Nothing here publishes, tags or stages a package. Registry publication is tier 3
and the operator's alone.
