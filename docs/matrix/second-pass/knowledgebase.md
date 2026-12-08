# knowledgebase: second pass

Repo `../knowledgebase`, read at `8760290` (2026-12-05, branch head; 34 commits after the first pass's `a6cb0c6`).
Paths are repo-relative unless they start with `~`. Line numbers in files I only skimmed are marked "about".
Read only; nothing was run.

Two facts that change how to read everything below:

1. The frontend is Solid (`package.json:71`, `:49`, `:52`; `tsconfig.json` has `jsxImportSource: solid-js`). It is the only
   Solid app of the five: setlist, dfg.rocks and dfg.codes use React (`react-aria-components`, `tailwind-variants` in their package.json), and postgres.garden
   is on Effect UI (`../postgres.garden/docs/design/effect-ui.md:7`).
2. Epic ep-de70e4 ports this frontend from Solid to Effect UI (`effect/ui`, `BrowserHost`, client-only; user-confirmed 2026-12-06;
   Tailwind stays, daisyUI and Kobalte go). So anything Solid-specific below has a short life. I mark each frontend candidate
   as "neutral" (logic survives the port) or "Solid-bound".

---

## A. Changes since the first pass (rows 1-19)

1. Runtime and HTTP: changed. `nub`/Node became Bun (`2bebf61`); entry is `BunHttpServer.layer` + `BunRuntime.runMain`
   (`server/src/main.ts:6`, end of file). There is still one `main.ts`: no `main.bun.ts`/`main.node.ts` split and no `serve` wrapper
   (the template has both, `../effect-web-template/server/runtime.ts`). Production still serves the built client from an in-memory
   cache with SPA fallback (`server/src/main.ts:23-62`, `server/src/static-files.ts:1-55`). `GET /healthz` is new (`server/src/health.ts:1-50`).
   `server/src/runtime.ts:1-4` is an unused `ManagedRuntime` (task ts-5bdacd).
2. Versions: changed. `effect`, `@effect/platform-bun`, `@effect/platform-node`, `@effect/sql-pg`, `@effect/vitest` are `4.2.0`
   (`package.json:42-55`, `8760290`). graphile-worker is gone from `package.json`. `@effect/sql-pg` is still declared (`:44`) and unused by
   server code (the `rg` for `sql-pg|sql-sqlite` finds only `scraper/browser-cookies.ts` and `scraper/bookmarks-file.ts`, which I believe use sqlite).
3. Config: changed. Same `Config` use (`server/src/config.ts:8-11`, `server/src/main.ts` PORT/HOST). `.env` is now written by `ops dev db up`
   (`.env.example:1-3`); `GIT_COMMIT` (`server/src/health.ts`) and `NOTE_TRASH_RETENTION` (`server/src/services/note-history.ts:20`) are new. `EMBEDDING_URL` is gone.
4. Pools and roles: unchanged in shape: one `pg.Pool`, no per-request role (`server/src/db.ts:87-97` region, one `Kysely<DB>`). New: `DATABASE_OWNER`
   from `cartridge.json` is the graphile-migrate owner (`.gmrc.cjs:6-8`); production API still uses the `migration` login (`cartridge.json`, `secrets` block).
5. Typed handles: unchanged. `PgDB` with `execute`/`transaction`/`listen` (`server/src/db.ts:75-171`). Service tag ids are
   `knowledgebase/server/PgDB`, not the template's `effect-test/db/PgRootDB` pattern (`db.ts:73`; template `AGENTS.md` "Tag ids").
6. DB error mapping: unchanged. `server/src/pgErrors.ts:1-29` still has a 4-code enum and an opaque `catchDatabase`; the template's allowlist table
   (`../effect-web-template/server/dbErrors.ts`, 151 lines) and failure boundary are not adopted (tasks ts-427653, ts-0facb7).
7. Migrations and codegen: changed. The schema is now committed: `migrations/committed/000001.sql` (774 lines) plus `migrations/current/1-current.sql`
   (118 lines, note history, `232cc3a`). The numbered split files are gone. `.gmrc.cjs` replaces `.gmrc` and is a near copy of the template's.
   `afterCurrent` runs `bun run test:db` then `kysely-codegen` (`.gmrc.cjs:19-22`). `.kysely-codegenrc.json:2-3` still uses plural
   `includePatterns`/`excludePatterns` and points at localhost per ts-d40574.
8. Sessions and cookies: unchanged. Same cookie and table (`server/src/services/accounts.ts:21-47`, `:208-240`). New: API tokens (row 9).
9. Password auth: unchanged (register/login/change in SQL, `migrations/committed/000001.sql:305-444`). New: scoped bearer tokens `kbi_<hex>`,
   SHA-256 stored, scopes `ingest` and `notes` (`server/src/services/api-tokens.ts:1-101`, `d3c6373`); three auth middlewares
   (`shared/src/authentication.ts:19-66`, `server/src/services/auth-middleware.ts:19-84`). Still no verify, forgot or reset.
10. OAuth: unchanged (absent).
11. Authorization: unchanged. No RLS; `CurrentAccount` filter in each query. The middleware now provides `CurrentAccount` for cookie or token callers.
12. Rate limiting: unchanged. Still Postgres `login_attempts` inside the SQL functions; IP is `request.remoteAddress` with `0.0.0.0` fallback
    (`server/src/routes.ts:52`, `:67`); no `TRUSTED_PROXY_HEADER`, no Valkey (task ts-6e3eee). `server/test/rate-limit.test.ts:5-11` still tests a local copy of the IP helper.
    Guess: behind the platform's tailnet ingress every client may share one IP; unverified.
13. Realtime: changed. Trigger now announces each kind once per transaction (`2291df0`); the event is `{kind}` only, filtered by `account_id`
    (`server/src/services/realtime.ts:5-55`); `sources` is a third kind. Server SSE shape and client unchanged (`server/src/sse-route.ts`, `app/src/lib/sse.ts`).
14. Worker and mail: changed. Worker, `embedding-process` and embeddings removed before first deploy (`9bf32c4`); `worker/` does not exist. A purge of deleted
    notes now runs in-process: `Effect.repeat(Schedule.spaced("1 hour"))` forked in `NoteHistory.make` (`server/src/services/note-history.ts:25-45`). No mail.
    The embeddings task is re-filed as a shared service (ts-ded472).
15. Test harness: changed. The DB tests now use a copy of the template harness (`1605a86`): `server/test/apiHarness.ts` (73), `testDatabase.ts` (39),
    `globalSetup.ts` (20), `clients.ts` (62). The suite is `ops dev db test -- vitest --project api` (`package.json:15`). `RUN_DB_TESTS` is gone; three
    vitest projects `app`, `unit`, `api` (`vitest.config.ts`, projects named at `:37`, `:48`, `:63`). pgTAP runs via `pgtap db-tests` (`package.json:16`, `pgtap.ts` pinned to a commit, `:92`).
    The harness is trimmed against the template's (no `Worker`, no mail capture); ts-69c904 plans to replace it with stompbox `TestApp`.
16. Telemetry: unchanged. No tracing module, no OTLP (rg for `otlp|opentelemetry|devtools` in the repo finds only `AGENTS.md` and `scraper/x-consts.ts`). Task ts-f24d56.
17. API contract: unchanged shape (`shared/src/httpApi.ts`, 343 lines, now three groups: public, api, ingest, plus a notes middleware). Client now builds
    `HttpApiClient.make(KnowledgebaseApi)` (`app/src/lib/api.ts:5-13`). Task ts-75c84b still describes the old fetch wrapper and is stale.
18. Deployment: changed. `Dockerfile:1-30` is `oven/bun:1.4.4`, runs `bun server/src/main.ts`. `cartridge.json` has a `migrate` block (`bun run migrate`),
    `/healthz`, `routes: tailnet`, `DATABASE_OWNER`, `NOTE_TRASH_RETENTION`; extensions drop `vector` and `pg_hashids` stays. `docker-compose.yml` and `docker/` are gone. `rel/overlays/bin/*` (Elixir release scripts) is still tracked, unused. `.github/workflows/ci.yml:17-30` still uses `nub`, `nub.lock`
    and `docker/Dockerfile.postgres`, which no longer exist (stale CI).
19. App-only features: new: note history and trash (`232cc3a`, `docs/design/note-history.md`), sources (saved X/Reddit posts: `server/src/services/source-store.ts`, 302 lines,
    `shared/src/sources.ts`), desktop scraper CLI (`scraper/`), API tokens. Embeddings removed. Search remains and is moving to stompbox `/search` (ep-619766), so it is not a candidate.

---

## B. New rows (frontend and tooling)

### 20. Frontend stack

Solid 1.9 (`package.json:71`), `@solidjs/router` 0.16 (`:51`), client-only SPA, Vite 7 + `vite-plugin-solid` + `@tailwindcss/vite`
(`vite.config.ts:1-12`). Routes are declared in one file (`app/src/entry.tsx:28-46`); files under `app/src/routes/` are plain components, not file-routed.
`/api` is proxied to :3001 in dev (`vite.config.ts:18-20`). No SSR (task ts-c4e933 asks for first-paint SSR). 6,347 non-test lines in `app/src`.

### 21. Server state in the browser

`HttpApiClient.make(KnowledgebaseApi)` over `FetchHttpClient`, run once with `Effect.runSync` (`app/src/lib/api.ts:5-13`). Reads are TanStack Query
(`@tanstack/solid-query`): one file of `queryOptions` factories, 141 lines (`app/src/lib/query.ts:1-141`), each doing `Effect.runPromise(api.x(...))`
(41 `Effect.runPromise` calls in `app/src` outside tests). Invalidation: SSE events invalidate query-key prefixes
(`app/src/lib/realtime.tsx:9-37`, the `staleQueries` map); mutations use `onSuccess` invalidation in components. Default `staleTime` 30 s (`query.ts:7-13`).
Planned: TanStack DB + PGlite offline store (ep-847cd7, ts-df7fa9, ts-bc5089 now "re-scope to an Effect service over PGlite").

### 22. Forms and validation

No form library. Each form hand-rolls `createSignal` per field, a local `validate()` that checks only emptiness, and a `fieldErrors` object
(`app/src/components/auth/login-form.tsx:11-33`; `register-form.tsx`, `password-form.tsx`, `profile-form.tsx` do the same). Schema errors from the API do not reach fields:
the API's `InvalidOperation` is not in this app (no failure boundary), and the form reads only `err.status` to pick one of two strings (`login-form.tsx:38-46`).
Contrast: the template's `useForm` decodes with the shared schema and maps API errors to fields (`../effect-web-template/app/forms.ts:1-104`).

### 23. UI kit

Kobalte 0.13 for `Dialog` and `DropdownMenu` only (`app/src/components/ui/modal.tsx:3`, `dropdown.tsx:2`); daisyUI 5 classes (`btn`, `alert`, `modal-box`) on Tailwind 4;
`tailwind-variants` is not used. Own components in `app/src/components/ui/`: Button 67, Dropdown 62, Flash (toast) 67, Icon 434 (inline SVG table), Input 67,
Modal 53, Panel 26, SearchField 24, Textarea 61 = 861 lines; `layout.tsx` 200; `app/src/app.css` 1,291 lines of tokens and styles. No Field component: label, error and input are inside `Input`.
The port to Effect UI drops daisyUI and Kobalte (ep-de70e4).

### 24. Auth UI

Login, register, settings (profile, password, API tokens) pages: `app/src/routes/login.tsx`, `register.tsx`, `settings.tsx`. No verify, forgot or reset pages (no backend for them).
The current user comes from `AuthProvider`, which calls `GET /api/me` once at startup into a signal (`app/src/lib/auth.tsx:16-27`), `login`/`register`/`logout`
wrap the API and clear the query cache (`auth.tsx:29-48`). Route guard is copy-pasted in eight route files (`app/src/routes/tasks.tsx:13-18` and `:54`; task ts-08880c).

### 25. Error display

Many helpers, none shared. Errors become fixed strings per call site: `addFlash("error", "Failed to ...")` in 11 components (`app/src/components/ui/flash.tsx:19-27` and call sites such as
`task-row.tsx:26`, `note-editor.tsx:56`), and inline `<p class="text-error">Failed to load ...</p>` fallbacks in about 12 places (`app/src/routes/tasks.tsx:83`, `graph/index.tsx:168`).
The `message` and `traceId` of an API error are never shown. ts-cb9bee records one cost: a taken title shows "Failed to save note".

### 26. Tooling

Scripts in `package.json:6-32`: `ci` runs format, lint, typecheck, test. `oxlint` and `oxfmt` are `latest` (`:91`, `:90`). `.oxlintrc.json:1-12` enables the `react` plugin on Solid code (ts-d5d3d9).
`tsconfig.json`: no `@effect/language-service` plugin and no `deterministicKeys`; `@effect/tsgo 0.73.7` is a dev dependency (`package.json`) but `prepare` does not exist (ts-b14126).
No `sgconfig.yml`, no `rules/`, no `rule-tests/`, no `lefthook.yml`, no `patches/` (`ls -a`). `scripts/verify` (11 lines) is what `ops signoff` runs: format, lint, typecheck, unit tests, build.
Task ts-cb6fa4 plans `templateCopies` and the template's rules; ts-00ec3d plans the effect-ts rule pack.

### 27. Tests

Vitest 5, three projects (`vitest.config.ts`, projects named at `:37`, `:48`, `:63`). `app`: jsdom + `@solidjs/testing-library`, 34 test files under `app/`; helper `renderWithQuery` (`app/src/lib/test-utils.tsx:1-40`).
`unit` and `api`: server tests; `api` runs the real `application` through `TestApi` on a free port (`server/test/apiHarness.ts:30-52`) against `<db>_test` (`testDatabase.ts`),
guarded by `assertTestDatabaseName` (`testDatabase.ts:19-23`). Auth in tests: real register endpoint, cookie jar per client (`server/test/clients.ts:20-30`, `:55-62`).
pgTAP: `db-tests/00-03*.sql` run in `afterCurrent`. E2E: one Playwright spec, `e2e/knowledgebase.spec.ts`, logs in through the form with
`KB_E2E_USERNAME`/`KB_E2E_PASSWORD` defaulting to a real-looking username and `password` (`e2e/knowledgebase.spec.ts:3-4`), against a dev server that must already run on :5173
(`playwright.config.ts:9`, task ts-4131f6). No fixtures file, no per-test user.

### 28. Dev environment

`bun run db:up` = `ops dev db up` writes `.env` (`package.json:20`, `.env.example:1-3`); `db:reset`, `db:latest` (`graphile-migrate watch --once`), `db:types` (kysely-codegen), `db:seed`.
`bun run dev` runs `mprocs` over client, server, db watch and typecheck (`package.json:5`). `scripts/worktree-setup` (6 lines) is `bun install --frozen-lockfile`.
`scripts/dbEnsure.ts` (167 lines) imports `npm-run-all`, which is not in `package.json`, and uses `Schema.TaggedError`; `bun run db:ensure` (`package.json:21`) likely fails (guess; not run).
Template uses `ops dev db up` for the same job. No docker-compose (removed).

### 29. Deploy

`cartridge.json`: one service, bun, tailnet route, `/healthz`, a `migrate` block that runs `bun run migrate` with the `migration` login. Dockerfile: three stages (`deps`, `build`, `runtime`), runtime copies sources, no bundle (`Dockerfile:12-30`).
Migration runs outside the process, as in the template. No worker service.

### 30. Agent docs

`AGENTS.md:1-13` ("Task Tracking") still says **prog** with `prog ready`; the global rule says `tasks` (stale tool name). `AGENTS.md:15-17` ("Package management": "Run packages with `bun` and `bunx`")
and `AGENTS.md:29-39` ("Backend reference": "The backend follows ../effect-web-template. Before you add or change a backend pattern...") read the same in `dfg.codes/AGENTS.md:31`,
`dfg.rocks/AGENTS.md:30` and `postgres.garden/CLAUDE.md:32` (rg match of the first line). Candidate for one shared snippet via `templateCopies`. `AGENTS.md:34-35` says "this app does not depend on [stompbox] yet".

---

## C. stompbox use

Version in `package.json`: none. `rg -i stompbox` outside `node_modules` and the lockfile matches only `AGENTS.md:34-35`. No subpath imported.
Local code that duplicates what stompbox is meant to ship (per AGENTS.md:34 "Security code and auth SQL will come from stompbox", and tasks ts-427653, ts-69c904):

- failure boundary and `DatabaseError` table: `server/src/pgErrors.ts:1-29`, `server/src/db.ts:22-39` (task ts-427653 says to take them from `@danielfgray/stompbox/http/server`);
- test harness: `server/test/apiHarness.ts`, `testDatabase.ts`, `globalSetup.ts` (copied from the template by user decision, ts-69c904 swaps them for `stompbox/testing` `TestApp`);
- session, cookie and auth SQL: `server/src/services/accounts.ts:21-47`, `migrations/committed/000001.sql:305-444`.
  No comment says "stompbox does not ...". The stompbox `/search` move is in ts-06b10f.

---

## D. Candidates (ranked)

1. Session cookie, token hash and session lookup + auth SQL
   - `server/src/services/accounts.ts:21-47` (generate/hash token, cookie strings, TTL), `:208-240` (validateSession, expiry delete), `:269-290` (invalidate); SQL `migrations/committed/000001.sql:290-444` (register, login with dummy hash, change password, `record_login_attempt`); `server/src/services/auth-middleware.ts:19-37` (cookie `HttpApiMiddleware`). About 450 lines.
   - Does: sessions in `app_private.session_tokens`, pgsodium password hashing, per-IP rate limit in SQL.
   - Varies: table and schema names, TTL, cookie name, rate limits, whether the IP limit lives in SQL or Valkey (template).
   - Destination: stompbox auth module (AGENTS.md:34 already says so). A security fix here must reach all apps: highest value.
2. Scoped API tokens
   - `server/src/services/api-tokens.ts:1-101`, `server/src/services/auth-middleware.ts:39-84` (`withScope`), `shared/src/authentication.ts:33-66`, migration table `app_private.api_tokens`; about 250 lines. Mint/list/revoke/resolve, prefix `kbi_`, SHA-256 at rest.
   - Varies: token prefix, scope names (`TokenScope` in `shared/src/sources.ts`), table location.
   - Destination: stompbox auth module (opt-in). I did not check whether another app has bearer tokens (`rg api_tokens` found none in the other four).
3. Test harness copy
   - `server/test/apiHarness.ts:1-73`, `testDatabase.ts:1-39`, `globalSetup.ts:1-20`, `clients.ts:1-62`; about 195 lines, a trimmed copy of the template's (`diff` shows 196/68/77 changed lines against the template's 135/36/58-line files). dfg.codes has its own `server/test/apiHarness.ts` (66 lines) and `globalSetup.ts`.
   - Varies: the layers the server needs, the registration helper.
   - Destination: stompbox `/testing` (`TestApp`), already planned (ts-69c904). Convention until then: drift between copies is certain.
4. Realtime: Postgres `NOTIFY` to SSE, server side
   - `server/src/db.ts:127-165` (`listen`: one `pg.Client`, errors as stream failures), `server/src/services/realtime.ts:1-56` (decode, `PubSub`, retry with backoff), `server/src/sse-route.ts:1-41`, `server/src/services/sse-stream.ts:1-13` (15 s keepalive); trigger `app_private.notify_realtime` in `migrations/committed/000001.sql:602-690`; about 320 lines.
   - Varies: channel name, event payload schema, what identifies the owner (`account_id`), auth for the stream.
   - Destination: stompbox module (the template has its own 244-line `server/services/realtime.ts`, so three variants exist: template, knowledgebase, dfg.rocks `server/api/realtime.ts`, 46 lines). Neutral to the frontend.
5. Browser SSE client with reconnect, decode and query invalidation
   - `app/src/lib/sse.ts:1-90` (`createEventSource`), `app/src/lib/realtime.tsx:1-38` (prefix invalidation map); about 130 lines. Four apps each write their own: `setlist/src/components/live.ts` (106), `dfg.rocks/app/lib/hooks/useRealtimeSync.ts` (55), `dfg.codes/src/lib/live-projects.ts` (40).
   - Does: `EventSource` with credentials, exponential backoff capped at 30 s, a `/api/me` probe to stop on 401, Schema decode of each frame.
   - Varies: schema, endpoint, what an event invalidates.
   - Destination: stompbox client module returning an Effect `Stream` of decoded events. Mostly neutral: the reconnect and decode logic (`sse.ts:34-72`) is framework free; the signal and `onCleanup` wrapper (`sse.ts:1-12`, `:74-90`) is Solid-bound, and `realtime.tsx` is Solid-bound. Also fits Effect UI.
6. Health route
   - `server/src/health.ts:1-50`; a near copy of the template's `server/health.ts` (73 lines; the template's also probes the worker and the second pool). The platform contract is cited in its own comment.
   - Varies: probes (databases, worker, Valkey).
   - Destination: stompbox module with a list of probes as parameter. Small (50) but every app deploys it.
7. Static client serving with SPA fallback and security headers
   - `server/src/static-files.ts:1-55`, `server/src/main.ts:17-62`, `server/src/app.ts:14-35` (`securityHeaders`, CSP), `:81-98` (dev CORS); `server/test/static-files.test.ts` (131 lines). About 190 lines plus 131 of tests.
   - Varies: CSP sources (X media hosts here), dist directory, dev origin.
   - Destination: stompbox module, only for SPA apps (this one and postgres.garden may need it; I did not check). The template serves via TanStack Start, so it has none.
8. `PgDB`: Kysely service with transaction-in-context and `listen`
   - `server/src/db.ts:1-171`; the template's `PgRootDB`/`PgAuthDB` is 244 lines with spans and roles. Differences: single pool, no per-request role, no `db.query` span.
   - Varies: roles, pool count.
   - Destination: stompbox database module (stompbox ships "the database" per ts-427653's quoted ADR 0005); the `ActiveTransaction` `Context.Reference` pattern (`db.ts:68-73`) is the reusable idea.
9. DB error mapping and failure boundary (from the template, not yet adopted)
   - `server/src/pgErrors.ts:1-29` and the HTML 500 page in `server/src/app.ts:45-75`, replaced by stompbox `http/server` per ts-427653. Listed because this app's version is the weaker copy; fix the template/stompbox once and delete this.
10. Dev CLI chores

- `scripts/verify` (11 lines), `scripts/worktree-setup` (6), `.gmrc.cjs` (22, near copy of the template's). Varies: only names. Destination: template copy (`templateCopies`, ts-cb6fa4 shows the mechanism).

11. In-process scheduled purge

- `server/src/services/note-history.ts:25-45`: fork a `Schedule.spaced("1 hour")` job in a service's `make`; a failed run is logged and retried. 20 lines, generic; the SQL function is app-specific. Destination: stompbox, small helper `repeatInBackground(name, schedule, effect)` (guess). Worth it only if another app wants a no-worker scheduler (postgres.garden has `worker/expiredPlaygrounds.ts`; I did not compare).

12. Frontend, framework-neutral logic

- Auth boot and login/logout cache clearing (`app/src/lib/auth.tsx:16-48`, 58 lines): shape is "fetch `/me` once, hold user, clear cache on login/logout", Solid-bound as written. Template has `app/token.ts`, `app/redirect.ts` for React.
- Theme (light, dark, system) with `data-theme` and `localStorage` (`app/src/lib/theme.tsx:1-56`): logic neutral (`getStoredTheme`, `applyTheme`, lines 5-21), provider Solid-bound. Destination: convention or small shared snippet.
- API error to message helper: this app has none (Section E); the template's `app/forms.ts` plus stompbox `http/client` `errorMessage` (named in ts-427653) is the fix. Neutral.
- Toast store (`app/src/components/ui/flash.tsx:1-33`, signal store plus timeout): store logic neutral, rendering Solid and daisyUI bound.

13. `.oxlintrc.json`, `.oxfmtrc.json`, `tsconfig.json`: differ from the template (React plugin on Solid, no Effect language service); a convention, via `templateCopies`.

Not candidates (app-specific): markdown and sanitizer (`server/src/lib/`, and the client copy, ts-2213ea), note derivation SQL, graph service, sources and scraper, CodeMirror editor, d3 graph, `icon.tsx` (434 lines of inline SVG; could be shared only as data).

---

## E. Pain points (open tasks, project knowledgebase, 2026-12-07)

Duplication or drift from other apps and the template:

- ts-69c904 (draft): replace the copied template harness with stompbox `TestApp`; follows ts-09f6a0 (copied "by user decision 2026-11-16").
- ts-cb6fa4: commit the template's `rules/` and `rule-tests/` through `templateCopies`; ts-00ec3d: the effect-ts ast-grep rule pack; ts-b14126: Effect toolchain and AGENTS.md section.
- ts-427653 (failure boundary and one Postgres error table, from stompbox), ts-0facb7 (one contract and handler module per API group), ts-6e3eee (Valkey rate-limit store), ts-f24d56 (tracing): each says "the template does X, this app does not".
- ts-bb7876: about 10 HTTP servers and pools built per test run (`http-api.test.ts` builds `layer(TestApi)` five times).
- ts-08880c: auth guard copy-pasted into eight routes (Solid). ts-75c84b: typed client "built and bypassed"; stale, since `app/src/lib/api.ts:5-13` now uses `HttpApiClient`.
- ts-d5d3d9: oxlint's React rules run on Solid code.
  Workarounds and rot:
- ts-d40574: `.kysely-codegenrc.json` points at localhost:5432; an empty `generated/db.ts` gives 183 type errors.
- ts-040580: `db:reset` names the live database. ts-cd1170: `db:seed` fails without the graphile_worker schema (worker removed). ts-126b2a: dev reset loses imported sources.
- ts-8ce4e9, ts-7653f7, ts-597a7d, ts-b4a251: test flakiness (requests before the router attaches, hang, load-sensitive pgTAP, 100 ms sleeps in realtime tests).
- ts-4131f6: e2e needs a hand-started dev server on :5173.
- ts-5bdacd: unused `ManagedRuntime` in `server/src/runtime.ts`; ts-fbc933 and ts-2213ea: dead files and dependencies.
- ts-a8f61b: `docs/architecture.md` is stale.
  Structural questions:
- ts-328345: liveview gateway, prove here or in the template first. The parent epic (ep-de70e4) records the user's 2026-12-07 decision that this app does not use stompbox liveview.

TODO/FIXME/HACK comments: `rg` finds none outside `node_modules`, the lockfile and generated code.

Also noted (not a task): `.github/workflows/ci.yml` installs `nub` and builds `docker/Dockerfile.postgres`, both gone, so CI cannot pass as written. Separately, `e2e/knowledgebase.spec.ts:3` defaults to a username that looks like a real person's account, against the "public by default" rule in the global instructions.
