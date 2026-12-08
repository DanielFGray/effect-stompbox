# Second pass: what the apps could share

Goal: find code in five apps that should become shared: a stompbox module
(this repository, package `@danielfgray/stompbox`, a grab-bag of opt-in
Effect modules), the template (`../effect-web-template`, a copy-and-edit
starter), or a convention every app adopts (a refactor). The apps are
setlist (package name giglist), dfg.rocks, dfg.codes, knowledgebase and
postgres.garden, sibling checkouts of this repository.

A first pass (2026-10-31) covered only the backend:
`docs/matrix/` (README.md, ROWS.md, apps/<app>.md). Do not
redo it. For rows 1-19 of ROWS.md, report only what changed since that file
was written, in one or two lines per row ("unchanged" is a fine answer).

## Rules

- Read only. Edit no file in any repository. Run no install, build, test,
  migration, `ops` or `heavy` command. `git log`, `rg`, `fd`, `ripwire`,
  `tasks list/show` are fine.
- Cite every claim as `path:line` (repo-relative) or a commit SHA.
- Describe what exists. Mark a guess as a guess.
- Write your findings to the one file your brief names, and nothing else.
  Keep it under 500 lines. Your final message: five lines at most saying the
  file is written and the three strongest candidates.

## File layout

### A. Changes since the first pass (rows 1-19)

### B. New rows

20. Frontend stack: framework, router, SSR or SPA, build tool.
21. Server state in the browser: how the client calls the API (HttpApiClient,
    fetch, server functions), caching (TanStack Query, other), invalidation.
22. Forms and validation: library, how schema errors from the API reach fields.
23. UI kit: component library (react-aria-components, kobalte, other),
    styling (tailwind, tailwind-variants), the app's own shared components
    (Button, Field, Modal, Toast, Layout), and how many lines they are.
24. Auth UI: sign-in, register, reset, verify, settings pages; how the
    client knows the current user.
25. Error display: how an API error reaches the user (one helper or many).
26. Tooling: package.json scripts, tsconfig, oxlint config, ast-grep
    (sgconfig.yml ruleDirs, own rules/), formatter, lefthook, patches/.
27. Tests: unit and HTTP test layout and harness, database tests (pgTAP or
    other), e2e (Playwright config, fixtures, how e2e signs in).
28. Dev environment: setup script, `.env` generation, ops dev db, mprocs,
    docker-compose, codegen (kysely-codegen, pg-sourcerer).
29. Deploy: cartridge.json, Dockerfile, migrate step, process layout.
30. Agent docs: AGENTS.md / CLAUDE.md rules that read as copies of another
    app's (quote the heading and a line).

### C. stompbox use

Version in package.json, subpaths imported (rg the imports), and any local
code that wraps, patches, works around or duplicates a stompbox subpath
(comments such as "stompbox does not ..." count).

### D. Candidates

Each piece of code that is not specific to this app: it would work in
another app unchanged or with a parameter. One entry each: path:line range,
lines, what it does, what would vary per app, and the destination you would
guess (stompbox module, template, or convention). Rank by value: size times
how likely a fix to it must reach other apps.

### E. Pain points

TODO/FIXME/HACK comments and open tasks in this app's project
(`tasks list -p <project> --json`, status not done/canceled) that are about
duplication, drift, a missing shared piece, or a workaround.
