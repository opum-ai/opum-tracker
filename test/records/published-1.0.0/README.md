# Published 1.0.0 records

What the published `@opum-ai/tracker` 1.0.0 answers, recorded before any
change of OTRK-18 step 1. Spec test 17 compares the new program against
these records; the only allowed difference is messages about Bun.

Recorded by `scripts/record-published-1.0.0.mjs` on darwin/arm64
with Bun 1.5.0 and Node v24.22.2, from the published
`@opum-ai/tracker` 1.0.0 start file. The program ran with Bun on PATH and
no git on PATH, in an empty temp directory, against a copy of `test/fixtures/`.

Placeholders in `cases.json`: `{{WORK}}` is the temp work directory,
`{{FIXTURES}}` is its `fixtures/` copy, `{{PORT}}` is the OS-chosen port of
the serve case.
