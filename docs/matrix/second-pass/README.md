# Second pass: what the apps could share (2026-12-07)

The first pass (`../README.md`, 2026-10-31) compared the backends of seven
apps. This pass reads five apps again (setlist, dfg.rocks, dfg.codes,
knowledgebase, postgres.garden) against what stompbox v0.6.2 and the template
offer today. It adds the frontend, tooling, tests, dev setup and deploy.

- Brief that every reader followed: `BRIEF.md`.
- Evidence, one file per app, every claim cited as `path:line`: `setlist.md`,
  `dfg.rocks.md`, `dfg.codes.md`, `knowledgebase.md`, `postgres.garden.md`.
- What stompbox and the template offer: `baseline.md`.

This file is the summary. It decides nothing. The decisions it needs are at
the end.

## Adoption today

Uses: the app imports the subpath. Copy: the app has its own code for the same
job. Blank: the app does not need it.

| Subpath        | setlist | dfg.rocks | dfg.codes  | knowledgebase | postgres.garden | template |
| -------------- | ------- | --------- | ---------- | ------------- | --------------- | -------- |
| /db, /visitor  | uses    | uses      | uses       | copy (1 pool) | uses            | copy     |
| /http(/server) | uses    | uses      | uses       | copy          | uses            | copy     |
| /http/client   | uses    | uses      | none shown | none          | uses            | own      |
| /mail          | copy    | uses      |            |               | uses            | copy     |
| /worker        | copy    | uses      |            |               | uses            | copy     |
| /delivery      | `[]`    | `[]`      | `[]`       |               | `[]`            |          |
| /auth          | copy    | copy      | copy       | copy          | copy            | copy     |
| /testing       | copy    | copy      | copy       | copy          | copy            | copy     |
| /checker       |         |           | uses       |               |                 |          |

`[]`: the app imports `/delivery` only to provide an empty `Features` list
and a file system, because `Visitor.layer` requires both
(`dfg.codes server/db.ts:18-22`, `postgres.garden server/database.ts:44-63`,
`dfg.rocks server/databaseLayer.ts:16-22`, `setlist runtime.ts:84-90`).

The template imports nothing from stompbox. It still holds its own copies of
`/db`, `/http/server`, `/mail`, `/worker` and the auth SQL (`baseline.md` §2).

## What blocks sharing

1. **Two sources of truth.** The template is the reference that apps copy
   patterns from (template epic ep-9fc14e, and "copy the template's X" tasks in
   setlist ts-3d49be and dfg.rocks ts-90bed3). stompbox is the package that
   carries fixes to every app (ADR 0008, ADR 0010, ts-da32f5). The
   2026-11-10 decision says the template imports the stompbox packages, but it
   does not. Each pattern copied from the template has drifted (next section).
2. **No app runs SQL that owns tables.** `/auth` ships its tables as
   `/delivery` features. No app runs the delivery runner; all of them migrate
   with graphile-migrate. So all six session implementations stay local. The
   search amendment (ts-bb78f9) covers SQL that defines only functions, not
   SQL that defines tables.
3. **`/testing` is adopted in name only.** Merge commits in setlist
   (`fabd585`), dfg.rocks (`00a286c`) and postgres.garden (`466d621`) say
   "adopt /testing". No file imports it. Each app keeps a drifted copy of the
   template's harness: `testDatabase.ts` exists in six repositories.

## Candidates

### A. Adopt what stompbox already ships (no design needed)

| Code                                                                   | Lines | Evidence                                                                     |
| ---------------------------------------------------------------------- | ----: | ---------------------------------------------------------------------------- |
| setlist `worker/email/` replaced by `/mail`                            |   291 | `setlist.md` C, D1; the SES provider and provider names have already drifted |
| setlist `worker/worker.ts`, `job.ts` replaced by `/worker`             |   160 | same `completeJobBatchDelay` fix in three copies                             |
| template copies of `/db`, `/http/server`, `/mail`, `/worker`           | ~1100 | `baseline.md` §2 table                                                       |
| knowledgebase `pgErrors.ts` and boundary replaced by `/http/server`    |   ~60 | ts-427653 already plans it                                                   |
| `errorMessage` in dfg.codes (it shows no API errors) and knowledgebase | small | `dfg.codes.md` row 25                                                        |

### B. New stompbox modules (code that exists in 3 or more apps, has no shared home, and has drifted)

| #   | Concern                        | Copies                                                                                                                                 | Drift seen                                                                                                                                                                                    |
| --- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Rate limit and client IP       | template, setlist, dfg.rocks, postgres.garden (~220 lines each, store 0.82–0.94 alike); dfg.codes reads headers itself                 | Three ways to pick the client IP: `TRUSTED_PROXY_HEADER` (template, postgres.garden), a fixed `x-real-ip` (setlist, dfg.rocks), and the first of three headers sent by the client (dfg.codes) |
| B2  | `/healthz` and dependency wait | 6 (39–78 lines each); wait loop in 3                                                                                                   | Probe lists, logging, untraced probes                                                                                                                                                         |
| B3  | In-process API (loopback)      | template, dfg.rocks, dfg.codes, postgres.garden                                                                                        | Loopback origin is `https` in the template and `http` in dfg.rocks; a cookie jar keeps a Secure cookie only over https                                                                        |
| B4  | Tracing layer                  | 5 variants (9–54 lines)                                                                                                                | Only the template records `RequestSpanHeaders`; postgres.garden's client sends those headers anyway                                                                                           |
| B5  | Feedback record                | dfg.rocks, setlist, postgres.garden (~400 lines with UI)                                                                               | The log marker is `event: "feedback"` in two apps and `feedback: true` in setlist, but all three claim one shared log stream                                                                  |
| B6  | SSE stream                     | server: 4 variants; browser client: setlist, dfg.rocks, dfg.codes, knowledgebase                                                       | Keepalive, reconnect and replay differ                                                                                                                                                        |
| B7  | Pool options                   | postgres.garden `untraced`; dfg.rocks int8/time codecs; 11 copies of the `runnerOn(Effect.succeed(pool))` binding; dfg.rocks `add_job` | stompbox ts-45795f covers only `untraced`                                                                                                                                                     |
| B8  | Error classes 423 and 429      | 5 apps                                                                                                                                 | dfg.rocks has two classes for 429                                                                                                                                                             |

### C. Waiting for decision 2

- Sessions, cookies, passwords and the auth SQL: six copies, about 400 lines
  each. Every reader ranked this first, because a fix to it is a security fix.
  postgres.garden adds a Valkey cache, and knowledgebase adds scoped API
  tokens.
- The test harness and test database.

### D. Tooling

- ast-grep rules have two sources: the template's `rules/` (copied to three
  apps through `templateCopies`) and the effect-ts skill's rule pack. Tasks
  for both are open in the same apps (dfg.codes ts-1236b0 and ts-8194db;
  setlist ts-24eafb; template ts-3d5d34).
- The tsconfig Effect block (75 severity entries) is the same in dfg.codes
  and the template, so each rule change needs one edit per app.
- Dev scripts: `dbEnsure` in 5 versions (59–167 lines), `generateEnvFile` in
  5, plus `verify` and `worktree-setup`. Copying already caused one bug: a
  stale copy overwrote the template's `package.json` (ts-a272ba).

### E. Frontend

The apps use five stacks: TanStack Start (template, dfg.rocks), a Vite SPA
(setlist), React Router (dfg.codes), Solid (knowledgebase) and a VS Code
workbench (postgres.garden). Only code that runs in any framework is worth
sharing:

- Mapping `InvalidOperation.issues` to form fields: the template's
  `app/forms.ts`, setlist's own `fieldError`, and dfg.rocks `app/lib/form.ts`.
  This could be a `fieldIssues(error)` function in `/http/client`.
- The SSE client as a Stream of decoded events (B6).

The first pass decided that "the framework stops at the contract". These two
items would move that line.

## Bugs and stale facts found on the way

- **dfg.codes rate-limit key can be spoofed.** It uses the first of
  `cf-connecting-ip`, `x-real-ip` and `x-forwarded-for`
  (`server/discussion/request-context.ts:50-54`). The platform ingress
  overwrites `X-Real-Ip` only. No Cloudflare proxy sits in front, so a client
  can send its own `CF-Connecting-IP` and pick its rate-limit key (the
  ingress README in the platform repository, "Client address").
- The feedback log marker differs between apps (B5).
- knowledgebase: `.github/workflows/ci.yml` uses tools that no longer exist.
  `e2e/knowledgebase.spec.ts:3` uses a default username that looks like a
  real account.
- postgres.garden `package.json:298-300` holds the production sender address.
- dfg.rocks: `mprocs.yaml` runs a `worker` script that `package.json` does not
  define.
- These docs no longer match the code: dfg.rocks `CLAUDE.md:34` (says the app
  does not use stompbox), setlist `CLAUDE.md:7-8` (names TanStack Start),
  postgres.garden `CLAUDE.md:35` (names v0.4.0), stompbox
  `docs/checker/design.md:4` (says no code exists), and ADR 0009 (its subpath
  list is out of date).
- Many open tasks describe work that is done or name files that are gone. Each
  app file lists them in section E.

## Rule conflicts

- ep-9fc14e and the "copy the template's X" tasks lose to ADR 0008 and
  ADR 0010 wherever the code holds logic. The losing text is still in the
  ep-9fc14e description, setlist ts-3d49be and dfg.rocks ts-90bed3. ep-9fc14e
  itself defers "database handle, error mapping, sessions and auth" to the
  packages, so the conflict covers only the patterns it copies: rate limit,
  health and tracing.
- The stompbox epic ep-17a1b9 says "no stack layer, no wrappers around Effect".
  A "framework" may cross that line (ts-1f2d3c also asks about it).
- ADR 0007 says package SQL ships through the delivery runner, but every app
  migrates with graphile-migrate. The search work amends ADR 0007 for
  function-only SQL (ts-bb78f9). Auth needs the same answer for SQL that owns
  tables.

## Decisions (2026-12-07)

The user decided these with the question tool. Epic ep-16f643 tracks the work.

- **Split by kind.** Security and infrastructure code has one copy in
  stompbox: sessions, rate limit, `/healthz` and the dependency wait, the
  in-process API, mail and worker. The template imports it and shows only the
  wiring. Patterns that change per app, such as tracing setup and feature
  layout, stay template copies.
- **Frontend.** `/http/client` gets framework-neutral helpers only:
  `fieldIssues` and an SSE event stream.
- **Framework.** Decide after adoption (ts-8b1ccc).
- **SQL that owns tables.** Open (ts-dfb4b0).

Later the same day the user put the module moves on hold. The open question
is whether shared infrastructure ships as a package or as code each app owns,
with a sync tool that merges updates into local edits (ts-e04811).
