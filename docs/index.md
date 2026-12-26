---
# yaml-language-server: $schema=../.lore/schemas/reference.schema.json
type: Reference
title: Documentation
summary: Root index of this OKF documentation bundle, created by `lore init`.
generated:
  by: lore/0.15.1
  at: 2026-12-11T22:33:53.666Z
okf_version: "0.2"
---

# Documentation

This is the root index of an OKF documentation bundle, created by `lore init`.
Add concepts under `docs/` and link them from here. This file is the bundle's
entry point and the only one that carries `okf_version`.

## Decisions

- [Adopt the Opum Tracker design from opum-doc](adr/0001-adopt-the-opum-tracker-design-from-opum-doc.md) — the read-only boundary, the data-directory contract, and the legacy `.quest/` import.
- [Build Opum Tracker on Node and React, and read through the commands of Opum Tasks and Opum Context](adr/0002-build-on-node-and-react-and-read-through-commands.md) — Node 22, a React page, no database.

## Specs

- [Opum Tracker stage 1: see everything, live](specs/tracker-stage-1.md) — what the live page shows, and its 22 tests.
- [Opum Tracker stage 1: technical design](specs/tracker-stage-1-design.md) — how it's built, in six steps.

## Runbooks

- [First-publication stub for the @opum-ai/tracker npm name](runbooks/first-publication-stubs-for-the-opum-tracker-npm-name.md) — how the operator publishes the 0.0.0 reservation stub at the 18 December sitting.
