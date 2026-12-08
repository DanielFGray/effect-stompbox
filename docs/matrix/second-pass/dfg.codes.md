# dfg.codes: second pass

Repo `../dfg.codes`, branch `main`, read at `7de18d6` on 2026-12-07 (202 commits after the first pass's
`9ce49aa`). Paths are repo-relative. `sb` = `../stompbox` (v0.6.2), `tpl` = `../effect-web-template`.
First pass: `../stompbox/docs/matrix/apps/dfg.codes.md`.
Note: the repo's own tasks name files that are not on `main` (`Header.tsx`, `ui/Tabs`); I read `main` only.

## A. Changes since the first pass (rows 1-19)

1. Runtime/HTTP: changed. One entry `runSite` in `server/site.ts:88-127` runs `NodeRuntime.runMain(Layer.launch(...))`; `server/index.ts:62` (prod) and `server/dev.ts:60` (Vite in middleware mode) only supply a `Frontend` layer (`site.ts:56-66`). Still `@effect/platform-node`, still Bun from source (`package.json:16`: `start` is `bun server/index.ts`, `:16`). `/healthz` added (`server/health.ts:9-46`).
2. Versions: changed. `effect ^4.2.0`, `@effect/platform-node ^4.2.0`, `@effect/sql-pg ^4.2.0`, `kysely ^0.29.2` (`package.json:59,46,47,62`; override `:107`). stompbox pinned `#v0.6.2` (`package.json:45`). Still no graphile-worker.
3. Config: improved. `HOST`/`PORT` via `Config` (`server/site.ts:119-122`), `GitHubConfiguration` via `Config` (`server/discussion/auth.ts:91-100`), `GIT_COMMIT` (`server/health.ts:11`). No `process.env` in `server/db.ts` now (`server/db.ts:1-54`). `scripts/generateEnvFile.ts` shrank to 55 lines and writes only app settings; database URLs come from `ops dev db up` (`scripts/generateEnvFile.ts:1-6`, `:13-20`). `.gmrc.cjs:7-9` reads `DATABASE_OWNER` from env.
4. Pools/roles: changed. `withAuthContext` is gone. stompbox `ApiPool` (login `AUTH_DATABASE_URL`) and `OwnerPool` (`DATABASE_URL`) (`server/db.ts:21-24`); handlers run `Visitor.run` (`server/discussion/api.ts:117-119`); `RequestSession` and `RequestSettings` bound by the request middleware (`server/discussion/api.ts:47-70`). Sign-in, session lookup and the search-index writers use the owner pool (`docs/design/hosting.md:15-22`). Commits `003ab48`, `ef9b114`, `9020372`.
5. Typed handles: changed. `query = visitorDb<DB>()`, `ownerQuery = ownerDb<DB>()` (`server/db.ts:27,33`). Services call `query.one/maybe/exec` (`server/services/comments.ts:45`). Types still do not limit schemas.
6. DB error mapping: changed. `server/dbErrors.ts:7-10` is a `DatabaseAnswers.make` table with empty `codes`/`constraints`; services use `onSqlState` (`server/services/comments.ts:87-90`, `server/services/postLikes.ts:37-39`); `FailureBoundaryLayer.make(FailureBoundary, toHttpError)` (`server/discussion/api.ts:245`). The first pass's "unknown SQLSTATE answers 400 with driver text" is fixed (`d23fbfa`).
7. Migrations/codegen: changed. 10 committed migrations (`migrations/committed/`); `afterReset.sql` now also creates `pg_trgm` (`migrations/afterReset.sql:6`); `.gmrc.cjs` is a JS file that reads `DATABASE_OWNER` and runs codegen as `afterAllMigrations`/`afterCurrent` hooks (`.gmrc.cjs:11-20`). Migration 000007 rewrites `auth.current_session_id()` to read `my.session_id` (`migrations/committed/000007-session-setting-from-stompbox.sql:6-9`).
8. Sessions/cookies: mostly unchanged (cookie `discussion_session`, `cookieId.secret`, SHA-256, 30 days; `server/discussion/auth.ts:40-43,53-56,178-190`). Lookup now runs on the owner pool and joins `auth.users` (`:418-443`); `deleteDiscussionSession` on owner (`:445-446`). Commit `e9ad36a` "sign in through owner-owned functions".
9. Password auth: unchanged (absent).
10. OAuth: changed. Find-or-create moved into SQL `hidden.link_or_register_github` called from `signInGitHubUser` (`server/discussion/auth.ts:206-236`); OAuth state cookie decoded with Schema (`:154-163`, commit `e9f5cf1`). Task ts-61031b plans to replace it with the stompbox login broker client.
11. Authorization: not re-read (RLS migrations 000002-000010 not re-audited). `server/test/database-security.api.test.ts:23-50` lists the approved visitor surface; it now includes `public.posts`, `public.projects`, `search*` functions.
12. Rate limiting: unchanged (absent). Client IP still taken from `cf-connecting-ip`, `x-real-ip`, `x-forwarded-for` (`server/discussion/request-context.ts:50-54`); no trusted-proxy setting.
13. Realtime: changed, now present. SSE `GET /api/projects/events` with 15 s keepalive (`server/projects/routes.ts:44-68`) and a signed forge webhook (`:19-37`); client `EventSource` (`src/lib/live-projects.ts:28`). Commit `b7ffe48`. Still no LISTEN/NOTIFY.
14. Worker/mail: unchanged (absent). No graphile-worker in `package.json`.
15. Test harness: changed. Vitest with `@effect/vitest`, two projects `unit` and `api` (`vitest.config.ts:10-34`); `*.api.test.ts` run against `<db>_test` through `ops dev db test` (`package.json:20`); in-process `TestApi` serves the router on a free port (`server/test/apiHarness.ts:19-53`). Playwright still builds and starts the real server (`playwright.config.ts:9-18`). Commit `09b9d2a`.
16. Telemetry: changed. `OtlpLive` is now built and provided (`server/tracing.ts:7-9`, `server/site.ts:107`); no DevTools layer, no request-header span filter. Console logger `Logger.consolePretty` (`server/site.ts:112`).
17. API contract: grew. Added `/search`, `/projects` (`src/services/discussion-api.ts:118,120`); `FailureBoundary` middleware tag lists app errors (`:56-69`); error classes in `src/services/discussion-errors.ts:1-41` are browser-safe.
18. Deployment: changed. Route `danielfgray.com`, `/healthz` health check, `pg_trgm`, webhook secret (`cartridge.json:4,11,17,58`); Dockerfile unchanged in shape (`Dockerfile:1-15`); `nixpacks.toml` not re-read.
19. App-only: new since first pass: page-view beacon (`server/page-views.ts:1-41`), GitHub project list + cache (`server/projects/*.ts`, 4 files, 336 lines), post/project search (moving to stompbox `/search`, epic ep-619766; not listed below).

## B. New rows

### 20. Frontend stack

React 19 + React Router 8 framework mode, SSR with prerender of `/blog/<slug>` (`react-router.config.ts:22-36`), Vite 8 (`package.json:103`, `vite.config.ts:76-113`), MDX content with Code Hike (`vite.config.ts:81-97`), Tailwind 4 (`package.json:100`). The Effect server renders pages: `PagesLive` calls React Router's `createRequestHandler` (`server/site.ts:129-147`). Loaders reach the API through a load-context key `discussionApi` (`src/lib/discussion.server.ts:8-24`). The only app of the five on React Router (others: TanStack Start/Router, Solid, Vite SPA; `package.json` of each).

### 21. Server state in the browser

Two paths. Browser: one `HttpApiClient.make(DiscussionApi)` over `FetchHttpClient` (`src/lib/discussion-client.ts:6-12`), called as `Effect.runPromise(client.x())` inside TanStack Query hooks (`src/lib/comments.tsx:46-127`, 10 hooks, 128 lines). Cache: `staleTime: Infinity`, `retry: 0` (`:15-23`); invalidation by manual `invalidateQueries` after each mutation (`:72-75`, `:89-92`, `:104-107`). Server (loaders): in-process typed client (`server/inProcessApi.ts:40-64`), loaders call `Effect.runPromise(postActivity(api))` (`src/lib/discussion.server.ts:43`). The server client forwards no cookies, so loaders are always anonymous (`docs/design/hosting.md:36-41`).

### 22. Forms and validation

No form library. The comment form reads `FormData` by hand and trims the body (`src/components/Comments.tsx:346-366`); no schema-error-to-field path. `zod` is used only in `src/components/CodeWithTabs.tsx:4`.

### 23. UI kit

`react-aria-components` in 6 files (`src/components/HostingProviders.tsx`, `TagFilter.tsx`, `CodeWithTabs.tsx`, `adventure/ChoiceDock.tsx`, `Editor/PreviewTerminal.tsx`, `article/SectionMenu.tsx`), `clsx`. `tailwind-variants` is a dependency (`package.json:75`) but no file under `src` imports it (rg, 0 hits). Own components: `src/components/` 5470 lines in total; `Button.tsx` is 22 lines with `[key: string]: any` props (`src/components/Button.tsx:9-21`). No Field, Modal or Toast. Buttons in the comment form are hand-styled `<button>` with long class strings (`Comments.tsx:393-421`). Open tasks ts-3f1fca and ts-d1fab6 plan a `ui/` layer on RAC.

### 24. Auth UI

No sign-in, register, reset or verify page. A "sign in with GitHub" link (`src/lib/comments.tsx:31-32`) and log-out button inside the comment form (`Comments.tsx:416-423`). The client learns the user from `useAuth` → `GET /api/session` (`src/lib/comments.tsx:34-40`; `server/discussion/api.ts:140-151`).

### 25. Error display

None for API errors. `useCreateComment` has no `onError`, and `Comments.tsx` shows no failure (rg `isError|\.error` in `src/components/Comments.tsx` finds only `console.error(e)` at `:363`). sb `/http/client` exports `errorMessage` (`sb src/http/client/index.ts:13-18`); dfg.codes does not import it. Page-level errors use `ErrorPage` (`src/components/ErrorPage.tsx:1-49`, `src/root.tsx:50-66`).

### 26. Tooling

- Scripts: `lint` = `oxlint --type-aware && oxfmt --check .` (`package.json:22`); `typecheck` = `react-router typegen && tsc --noEmit` (`:23`); `prepare` = `effect-tsgo patch --typescript --oxlint` (`:35`); `test` chains lint, typecheck, unit, api, e2e (`:21`).
- `tsconfig.json:18-103`: the Effect language-service block. The 75 `diagnosticSeverity` entries equal the template's, key for key (compared with `rg -o` on both `tsconfig.json`; commit `201411a` in the template). Path aliases `#~/`, `#server/`, `#generated/` (`package.json:6-10`).
- `.oxlintrc.json:1-74`: the template preset plus a test-file override that bans `Effect.runPromise`, `Effect.promise`, `pg` (`:34-69`).
- ast-grep: absent. No `sgconfig.yml`, `rules/`, `rule-tests/`, `lefthook.yml` or `patches/` (fd). Task ts-1236b0 and ts-8194db both plan it (two tasks for one job; see E).
- Formatter: oxfmt (`.oxfmtrc.json:1-9`).

### 27. Tests

- Unit: `src/**/*.test.ts(x)`, `server/test/*.test.ts` (vitest project `unit`, `vitest.config.ts:13-19`).
- API: `server/test/*.api.test.ts`, 606-line `discussion.api.test.ts`; harness `server/test/apiHarness.ts` (66 lines), `testDatabase.ts` (36), `globalSetup.ts` (23), `setup.ts` (9). `ops dev db test` resets the `_test` databases (`package.json:20`). Auth is faked by inserting `auth.users` and `hidden.sessions` rows on the owner pool and sending the cookie (`server/test/discussion.api.test.ts:55-100`).
- DB tests: no pgTAP. `server/test/database-security.api.test.ts:56-81` runs stompbox checker C1-C8 and a PUBLIC-execute query. Task ts-ed8f83 plans pgTAP.
- e2e: Playwright, 17 specs in `tests/`, starts `bun run-s db:latest start` (`playwright.config.ts:12-17`). e2e does not sign in: it stubs `/api/session` with `page.route` (`tests/comments-a11y.spec.ts:28-31`, `tests/star-votes.spec.ts:31-33`). No fixtures file; `tests/helpers.ts` (45 lines) has hydration-wait helpers.

### 28. Dev environment

`bun run setup` = install, `env:init`, `db:ensure`, `db:latest`, `db:types` (`package.json:25`). `ops dev db up` writes URLs (`scripts/dbEnsure.ts:86-99`; `package.json:26`). `docker-compose.yml` is gone (`ls` finds no such file). No mprocs. Codegen: `kysely-codegen` (`package.json:93`), run by graphile-migrate hooks (`.gmrc.cjs:11-20`); `generated/DB.ts` committed. `scripts/worktree-setup` (12 lines) and `scripts/verify` (8 lines) exist.

### 29. Deploy

`cartridge.json` (75 lines): one service, `/healthz` check (`:11`), migrate task `bun run db:migrate` with the `migration` login (`:61-72`); Dockerfile on `oven/bun:1.4.4` (`Dockerfile:3-15`). One process holds API, pages and SSE. No worker service.

### 30. Agent docs

`AGENTS.md` (53 lines; `CLAUDE.md` is a symlink).

- `AGENTS.md:45` "## Learning more about Effect", line `:50` "**completely**, and follow the links in the file when required." Same text as `tpl AGENTS.md:93-98`; also in pg-sourcerer, effect-smos.
- `AGENTS.md:21` "## Previewing changes", about `ops stage .`; the same section is in `dfg.codes-develop/AGENTS.md:21` (a sibling checkout, same repo). It restates the user's global "Previews" rule.
- `AGENTS.md:16` "Never run `ops dev db drop` or `ops dev db reset` on `dfg_codes_dev` from agent work" mirrors `tpl AGENTS.md:22` "Never `ops dev db drop` from agent work."
- `AGENTS.md:29-43` "## Backend reference" tells the agent to follow the template; names the stompbox subpaths `/db`, `/visitor`, `/http`, `/http/server`. It omits `/checker` and `/delivery`, which the code imports (`server/test/database-security.api.test.ts:13`, `server/db.ts:2`).

## C. stompbox use

Version `github:DanielFGray/effect-stompbox#v0.6.2` (`package.json:45`); lock resolves commit `13ca9ef` (`bun.lock:140`). sb `package.json` is 0.6.2.

Subpaths imported (rg): `/db` (`server/db.ts:1`, `health.ts:1`, `services/comments.ts:1`, `services/postLikes.ts:1`, `test/github-sign-in.api.test.ts:1`), `/visitor` (`server/db.ts:3`, `health.ts:2`, `services/auth.ts:1`, `discussion/api.ts:2`, `projects/cache.ts:1`, tests), `/http` (`discussion/request-context.ts:1`, `services/comments.ts:2`, `src/services/discussion-api.ts:1`), `/http/server` (`server/dbErrors.ts:1`, `discussion/api.ts:1`), `/delivery` (`server/db.ts:2`), `/checker` (`server/test/database-security.api.test.ts:13`). Not used: `/auth`, `/auth/*`, `/http/client`, `/testing`, `/worker`, `/mail`, `/liveview`.

Local code that works around or duplicates stompbox:

- `server/db.ts:18-22`: `Features` is `[]` and `NodeServices.layer` is supplied only because `Visitor.layer` requires them while the schema comes from graphile-migrate. Workaround for `Visitor` needing the delivery contract.
- `migrations/committed/000007-session-setting-from-stompbox.sql:5-9`: app SQL rewritten to match the `my.session_id` setting that `Visitor.run` binds.
- `server/discussion/auth.ts:40-56,178-190,418-446`: own session token, hash, validation, delete; stompbox `/auth` has `Sessions` (create/validate/revoke on the owner pool, `sb src/auth/Sessions.ts:13-105`; design `sb docs/auth/design.md`). Table shape differs (`hidden.sessions` with `cookie_id`; stompbox `auth_private.sessions` with uuid id, idle and absolute expiry).
- `server/test/apiHarness.ts`, `testDatabase.ts`, `globalSetup.ts`, `setup.ts`: copies of the template harness; `sb /testing` exports `TestApp` (`sb src/testing/index.ts:1`). Task ts-688908 (draft) plans the swap.
- `server/test/database-security.api.test.ts:33-35`: the `visitorSurface` list is hand-kept; ts-ed8f83 plans pgTAP.
- `src/lib/comments.tsx` does not use `/http/client` `errorMessage`.

## D. Candidates, ranked by value

1. **In-process API client** — `server/inProcessApi.ts:29-74` (about 74 lines; the part that is not specific is `:25-64` plus `loopbackClient` `:66-74`). Builds a typed `HttpApiClient` over `HttpRouter.toWebHandler` with a loopback `HttpClient`. `loopbackClient` and `InProcessOrigin` are the same code as `tpl server/loopback.ts:1-27` and `../dfg.rocks/server/loopback.ts` (45 lines); `tpl server/inProcessApi.ts` is 50 lines and dfg.rocks's is 78. Varies: the `HttpApi`, the router layer, the services context. Task ts-e77afb already wants a shared memo map here. Destination: stompbox `/http/server` (guess; one fix, three apps).
2. **Session cookie, token, hash, validate, delete** — `server/discussion/auth.ts:40-67`, `:165-190`, `:325-349`, `:418-446` (about 110 lines). Does what `sb /auth` `Sessions` plus `auth/http.ts` do. Varies: table and cookie name; sliding expiry the app lacks. Destination: use the existing stompbox module (needs a migration of `hidden.sessions`; guess on cost). Test fixtures copy the hash and random helpers: `server/test/discussion.api.test.ts:13-20,55-100`, `server/test/github-sign-in.api.test.ts:14-15`.
3. **Test harness** — `server/test/apiHarness.ts:1-66`, `testDatabase.ts:1-36`, `globalSetup.ts:1-23`, `setup.ts:1-9` (134 lines). `testDatabase.ts` is a rewrite of `tpl server/test/testDatabase.ts` that has dropped `forceIpv4` / `NODE_ENV: 'test'` and `DATABASE_HOST`, so the copies drifted. Varies: the services layer and the pools. Destination: stompbox `/testing` `TestApp` (ts-688908).
4. **SSE response with keepalive** — `server/projects/routes.ts:44-68` (25 lines). Same shape as `tpl server/api/events.ts:34-45` (49-line file); `../dfg.rocks/server/api/realtime.ts` (46) and `../knowledgebase/server/src/sse-route.ts` (41) are SSE routes too (their keepalive code differs or is absent; I did not diff them). Varies: the event stream and its encoder. Destination: stompbox `/http/server` helper `sseResponse(stream)`.
5. **Health route** — `server/health.ts:1-51`. Same job as `tpl server/health.ts` (73), `dfg.rocks/server/api/health.ts` (39), `knowledgebase/server/src/health.ts` (50): ping each pool within 2 s, `no-store`, log, 503 with `failed: [...]`. Varies: the pools and the extra checks. Destination: stompbox `/http/server` `HealthLive(pools)`; keep `HealthUntraced` with it.
6. **Dev scripts** — `scripts/dbEnsure.ts:1-102`, `scripts/generateEnvFile.ts:1-55`, `scripts/worktree-setup:1-12`, `scripts/verify:1-8`. Each app has its own `dbEnsure` (setlist 86, knowledgebase 167, postgres.garden 128, template `dbEnsure.mjs` 59 lines). dfg.codes's is Effect, the template's is plain JS with `postgres`. Varies: the env keys in `generateEnvFile`; `dbEnsure` varies nothing. Destination: template via `templateCopies`, or a stompbox bin (guess).
7. **tsconfig Effect block** — `tsconfig.json:18-103` (about 85 lines). The 75 severity entries equal the template's. Varies: `allowedUnstableApis`. Destination: template `templateCopies` or a shared tsconfig preset; each rule change now needs five edits.
8. **Client IP from headers** — `server/discussion/request-context.ts:50-54` (5 lines, plus `server/discussion/api.ts:36-39` origin from `x-forwarded-*`). The template reads one named header (`TRUSTED_PROXY_HEADER`, `tpl AGENTS.md` "Trusted proxy"). Here the first of three client-sent headers wins, and it keys the per-IP like limit (`migrations/committed/000001-discussion-schema.sql:213-218` per the first pass). Whether the platform proxy overwrites these headers is unverified. Destination: stompbox `/http/server` `clientAddress(request, { trustedHeader })`. Small, but a bug fix there must reach every app.
9. **Tracing layer** — `server/tracing.ts:1-9` (9 lines) versus `tpl server/tracing.ts:1-54` (DevTools, `RequestSpanHeaders`, service version) and `dfg.rocks/server/tracing.ts` (17). Three variants. Varies: service name. Destination: template or stompbox `/http/server`.
10. **Page-view beacon** — `server/page-views.ts:1-41`, `src/components/PageViews.tsx:1-132`, `src/lib/user-agent.ts`. Not used by the other four apps (rg `page-view|page_view` found no hit in dfg.rocks, setlist or knowledgebase). Would work elsewhere with a parameter (log sink). Low pull; only if another app wants it.
11. **Dev-tool config** — `.oxlintrc.json:34-69` test override (bans `Effect.runPromise` in tests) and `package.json:21-23` scripts. `tpl .oxlintrc.json` is 34 lines and setlist's is 7, so the copies differ. Destination: template / convention.
12. **GitHub OAuth by hand** — `server/discussion/auth.ts:22-34,81-190,206-320,351-416` (about 250 lines). In flight: ts-61031b replaces it with the stompbox broker client. Listed so no one ports it.

Not shareable: `server/site.ts`, `server/dev.ts`, `server/index.ts` (React Router + Vite bridge, 270 lines; no other app uses React Router), `src/entry.server.tsx` (React Router's stock file), `server/projects/*`.

## E. Pain points

TODO/FIXME/HACK in `server`, `src`, `scripts`, config files: none found (`rg` over those paths).

Open tasks (project dfg.codes, from `tasks list -p dfg.codes --json`, status not done/canceled) about duplication, drift, a missing shared piece or a workaround:

- ts-1236b0 (open): commit the template's `rules` and `rule-tests` through `templateCopies` and run `ast-grep scan` in lint. Sibling apps did this (setlist `d32388b`, garden `390945f`, dfg.rocks `bb38ebb` per the task).
- ts-8194db (open): lint with the effect-ts ast-grep rule pack from `~/.agents/skills/effect-ts/lint/`. Same goal as ts-1236b0 from a different rule source; two rule sources, one gate. (My reading; the tasks may be meant to merge.)
- ts-688908 (draft): replace the copied template test harness with stompbox `TestApp`.
- ts-ed8f83 (open): replace the checker test with pgTAP tests using stompbox helpers.
- ts-21fc61 (open): move search onto stompbox `/search`; drops typo correction (epic ep-619766).
- ts-61031b (open): GitHub sign-in through the stompbox login broker; one-time rewrite of GitHub ids to per-site ids.
- ts-e77afb (open): `InProcessApi` copies the site's context by hand; wants a shared memo map (`server/inProcessApi.ts:47-57`).
- ts-4f1adf (open): `ProjectsCache` runs in a second `ManagedRuntime` beside the site's graph (`src/lib/projects.server.ts:9,26`), without the site's config, logger or tracer.
- ts-4df38d (proposed): `runSite` builds and runs in one call, so no test serves the site layer with a stub `Frontend`.
- ts-97fe82 (open): `test:api` fails in a fresh worktree because `.env` writes empty `GITHUB_CLIENT_ID`/`SECRET` (`scripts/generateEnvFile.ts:16-17`).
- ts-4be2d2 (open) and ts-2abc9a (open): e2e runs against whatever `dist/` holds, and its server teardown orphans a process (harness papercuts).
- ts-ec78fb, ts-28aa0a (open): e2e and dev data need a seeded database; no shared seed tool.
- ts-0f7fb6 (proposed): generate Kysely types with pg-sourcerer instead of `kysely-codegen`.
- Data point from this pass: `tailwind-variants` is declared and unused (`package.json:75`); the `AGENTS.md` backend reference omits two subpaths the code imports (section 30).
