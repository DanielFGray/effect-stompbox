# dfg.rocks, second pass

Source state: `../dfg.rocks`, branch `feat/paid-booking`, read at HEAD `26e7131`
(2026-12-07); another agent committed `1aeb261` (Stripe deposit) and edited `server/runtime.ts` while I read, so line numbers for
`server/runtime.ts` and the paid-booking files may have moved. Anything about `familyBilling` mounting is cited at `26e7131` (`git show 26e7131:server/runtime.ts:204`). The first pass read `5d9f334`; 268 commits lie between them
(`git log --oneline 5d9f334..HEAD`). Citations are to the working tree. 24 files
differ from HEAD (`git status --short`: paid-booking work in `app/routes/_authed/book-lesson.tsx`,
`e2e/helpers.ts`, `scripts/e2eServer.ts`, `server/api/testing.ts`, `server/services/{testing,lessons,stripe,stripeWebhook,googleCalendar,billingCalculation}.ts`,
tests, `shared/{pricing,api/lessons}.ts`, `generated/db.ts`, plus new
`migrations/current/2-paid-booking.sql`). None of the claims below depends on those edits except where noted.
"Similarity" below is my own measure: `difflib` ratio over text with whitespace, quotes,
semicolons, commas and parens removed. It is a rough guide, not a diff.
Task ids come second; tasks are named by title.

Headline: since 5d9f334 the backend moved onto stompbox v0.6.2 and the
template's server shell. The first-pass file is out of date for rows 1-6, 14-18.
`CLAUDE.md:28-34` still says "this app does not depend on it yet" (stale; see E).

## A. Changes since the first pass (rows 1-19)

1. Runtime/HTTP: changed. `Bun.serve`/`serve.ts` and `handleApiRequest` are gone. `server/main.ts:20` runs
   `serveSite` (`server/shell/site.ts:48`, `BunHttpServer`, `HttpRouter.serve`); `/api/*` and `/healthz` go to the
   API handler built by `HttpRouter.toHttpEffect(HttpApiLive)` (`server/inProcessApi.ts:21`), all else to TanStack Start.
   Dev uses `server/dev.ts` through Vite's SSR runner (`server/shell/vite.ts`, 161 lines). Server functions run on the
   process's services via `runServerEffect` (`app/lib/serverEffect.ts:1-24`); 22 route/lib files use `createServerFn`.
2. Versions: changed. effect 4.2.0, `@effect/sql-pg` 4.2.0, kysely 0.29.9, graphile-migrate 2.0.0-rc.6,
   graphile-worker ^0.18.0, TypeScript ^7.0.2, vitest ^5.1.0, stompbox v0.6.2 (`package.json:38-75`).
3. Config/env: changed. `server/assertEnv.ts` is gone; every setting is read with `Config` where used
   (`Config.String/NonEmptyString/Redacted/Port` in `server worker`: 49 call sites). Remaining `process.env` read in app code: `app/routes/magic-login.tsx:32`.
   `docs/design/runtime.md` still says "Worker tasks read `process.env`" (stale; the worker is Effect now).
   `scripts/generateEnvFile.ts:1-80` unchanged in shape; `SECRET` still generated (`:21`), reader not re-checked.
4. Pools/roles: changed. Pools are stompbox `ApiPool`/`OwnerPool` (`server/pools.ts:1-8`); `Visitor.layer` checks the
   role contract at boot (`server/databaseLayer.ts:16-22`); `withAuthContext` is a 19-line wrapper over `Visitor.run`
   (`server/visitor.ts:11-19`). The migration owner name now comes from `DATABASE_OWNER` (`cartridge.json:52`, `.gmrc.cjs:4`).
5. Typed handles: changed. The hand-rolled `Database` class is deleted (`7b95fed`). Services use stompbox runners:
   `ownerDb`/`runnerOn` (`@danielfgray/stompbox/visitor`, `/db`), 18 files; `visitorDb`, 19 files. Types still do not
   restrict schemas (`generated/db.ts` holds `app_private`); not re-checked beyond `rg`.
6. DB error mapping: changed. `pgErrors.ts`/`HttpError` are gone. `server/dbErrors.ts:12-27` is a
   `DatabaseAnswers.make` table with 7 codes (LOCKD, WEAKP, OWNER, NTFND, DNIED, BLCNT, EMTKN). Failures are tagged
   classes (`shared/api/errors.ts`) behind one `FailureBoundary` (`shared/api/failureBoundary.ts:46-50`, `server/runtime.ts:211`).
   Migrations still raise 8 codes the table lacks (CDLEA, CREDS, ISMBR, LOGIN, MODAT, TAKEN, VRFY1, VRFY2;
   `rg "errcode = '"` over `migrations/`). What stompbox does with an unlisted custom code is unverified here (guess: unexpected, so 500).
7. Migrations/codegen: changed. 11 committed migrations (`migrations/committed/000001...000011.sql`) and 2 files in
   `current/`. `.gmrc.cjs` replaces `.gmrc`; `afterReset` also installs the worker schema (`.gmrc.cjs:15-21`);
   `afterCurrent` still runs `db:types` (`.gmrc.cjs:23`). `.kysely-codegenrc.json` adds `"dateParser": "string"`.
8. Sessions/cookies: unchanged in design: two-part token, sha256, 30-day absolute TTL
   (`server/services/sessions.ts:12-22`, `:140`). Cookie set in `server/api/raw.ts:7-14`. Guards are now HttpApi
   middleware `Session`/`Admin`/`Staff`/`Csrf` (`shared/api/guards.ts`, `server/api/guards.ts:10-45`) instead of per-handler
   `requireAuth`. No app imports `stompbox/auth` (`rg "stompbox/auth"` finds none).
9. Password auth: mostly unchanged. SQL functions still do login/reset/magic link (`server/services/auth.ts:200-255`);
   `assert_valid_password` is still commented out in SQL (`migrations/committed/000006.sql:132`). New: onboarding sets a
   password with `NewPassword` min 8 (`shared/api/onboarding.ts:20`). Staff-created account invitations
   (`server/services/invitations.ts`, `worker/email/mailKinds.ts:51-56`) are the main sign-up path.
10. OAuth: unchanged (`server/services/oauth.ts` Google/Apple; calls `link_or_register_user` at `:138`). Not re-audited.
11. Authorization: changed in SQL (paid-booking and payer rules in `migrations/current/2-paid-booking.sql`, 240 lines, uncommitted);
    TS side now uses `Admin`/`Staff` middleware. SQL surface not redone, as the brief says.
12. Rate limiting: changed. Valkey store via `layerStoreRedisConfig` (`server/services/rateLimiter.ts:16-24`);
    a `rules` table of 9 rules with `whenStoreDown` (`server/rateLimit.ts:22-34`); header `x-real-ip` only
    (`:93-100`); 1 s store timeout (`rateLimiter.ts:34`). Non-production gets a no-op limiter (`server/runtime.ts:98-103`).
    Forgot/reset now have limits (`rateLimit.ts:25-26`; before: none).
13. Realtime: same design (outbox + one LISTEN + SSE). Service is `server/services/realtime.ts` (378 lines); SSE handler
    is an HttpApi endpoint (`server/api/realtime.ts:9-40`). Client unchanged (`app/lib/hooks/useRealtimeSync.ts:1-55`).
    Open task: replay on reconnect (E).
14. Worker/mail: changed. The worker is no longer a separate process or service: `Worker.layer` runs graphile-worker
    inside the server (`worker/worker.ts:85-99`, merged in `server/app.ts:10-13`). Tasks are Effect (`effectTask`,
    `worker/worker.ts:25-55`); mail is stompbox `/mail` with `mailKind` per MJML file (`worker/email/mailKinds.ts:11-111`);
    `cap: false` (`:106`). Crontab now has 3 entries (`worker/crontab`), including `bills__issue_monthly` daily (it was never enqueued before).
15. Tests: changed. vitest includes `server/test`, `app`, `worker/email` (`vitest.config.ts:9`); 40 files in `server/test`,
    the API test is still the 2240-line `server/test/api.test.ts` over an in-process handler (`server/test/apiHandler.ts:1-28`).
    Test DB lifecycle now through `ops dev db test -- ...` (`package.json:26-28`) and `scripts/testDatabase.ts:1-34`.
    Auth faked by `GET /api/testing/login` (`server/api/testing.ts:148`). No `stompbox/testing` import (see C).
16. Telemetry: changed. OTLP **logs** only: `server/tracing.ts:15-17`, merged in `server/app.ts:18`, enabled by
    `OTEL_LOGS_EXPORTER=otlp` (`cartridge.json:54-55`). No trace export, no DevTools, no request spans (task: copy template's tracing, E).
    `/healthz` is now an HttpApi endpoint (`server/api/health.ts:12-39`) checking the API pool and `Worker.isRunning`.
17. API contract: changed. `shared/httpApi.ts:1-66` lists 34 groups; files under `shared/api/` total 2247 lines. Browser client is
    `HttpApiClient.make(Contract)` (`app/lib/api.ts:1-23`), still with `X-Requested-With` (`:19`). The orphaned `familyBilling` group
    in the first pass is now mounted (`26e7131:server/runtime.ts:204`).
18. Deployment: changed. One service `dfg-rocks-server` only (`cartridge.json`), `apiVersion: roamancer/v2`, `valkey: {}`,
    `objectStore: {}` (S3 for materials, `server/services/s3Objects.ts:1-42`), `migrate.staged` args (`cartridge.json:24-27`), roles by
    `DATABASE_VISITOR`/`DATABASE_OWNER` (`:51-52`). Dockerfile builds `dist` and runs `server/main.ts` (`Dockerfile:16-29`);
    `serve.ts` and the worker service are gone. `docker-compose.dev.yml` still exists; `mprocs.yaml` is stale (E).
19. App-only features, new since first pass: Stripe subscriptions and webhook (`server/services/stripe.ts` 529 lines,
    `stripeWebhook.ts` 372), paid booking (in progress), account invitations and onboarding (`invitations.ts`, `onboarding.ts`),
    practice takes, contact methods and spam flag, static scores (`staticScores.ts`), feedback endpoint, gallery, people pages.

## B. New rows

### 20. Frontend stack

TanStack Start (file routes, `app/routes/`), React 19, TanStack Router + Query, SSR with `_authed` as `ssr: "data-only"`
(`app/routes/_authed.tsx:7`), Vite 8 (`vite.config.ts:1-20`, plugins: `tanstackStart`, react, tailwind, `alphaTabAssets`).
Router builds one `QueryClient` with `staleTime: 30_000` and `setupRouterSsrQueryIntegration` (`app/router.tsx:11-30`).
Production: Vite build, then Bun shell (`package.json:11-12`). Template is also TanStack Start; setlist uses TanStack Router SPA; dfg.codes React Router.

### 21. Server state in the browser

Two paths. (a) Client queries call `HttpApiClient` through `Effect.runPromise(api.group.endpoint(...))` inside
`queryOptions` (`app/lib/queries.ts:63-80`). (b) Loaders and the auth state use `createServerFn` + `runServerEffect`
(`app/lib/auth.ts:46-61`, `app/lib/serverEffect.ts:1-24`). Forms that post before hydration call the API in process
through `callApi` (`app/lib/inProcessCall.ts:1-26`, `server/inProcessApi.ts:1-78`). Invalidation is by hand: key lists in
`invalidateStudentQueries` (`app/lib/queries.ts:24-59`) plus SSE-driven `invalidateQueries` (`useRealtimeSync.ts:19-27`).
The auth state travels as `JSON.stringify` / cast `JSON.parse` (`app/lib/auth.ts:60-65`); task "Server function getAuthUser round-trips its state through JSON" is open.
`CLAUDE.md:63-80` documents `api.courses.get()` calls; the code uses `api.coursesAdmin.courses()`: the doc is stale.

### 22. Forms and validation

TanStack Form (`useForm`, 10 files) with Effect Schema validators wrapped by `S.toStandardSchemaV1`
(`app/lib/validators.ts:1-28`; password min 6 there, min 8 server-side in `shared/api/onboarding.ts:20`). Field text comes from
`fieldError(field.state.meta.errors)` (`app/lib/form.ts:1-11`). API `InvalidOperation.issues` do not reach fields:
`rg "issues|InvalidOperation" app/routes app/components` finds nothing. An API refusal shows through `getErrorMessage`.
Auth pages post plain `FormData` to server functions and redirect with `?error=` (`app/lib/authForms.ts:36-55`). Template's
`app/forms.ts` (104 lines, `useForm` mapping issues to fields) is the gap; setlist has its own `fieldError` (`setlist/src/components/form.tsx:29`).

### 23. UI kit

react-aria-components ^1.22.1 + tailwind-variants ^4.0.2 + tailwind 4 + tw-animate-css (`package.json:69-71`). 25 files in
`app/components/ui/` = 1585 lines: Button (116), ComboBox (105), Select (100), ConfirmDialog (98), CheckboxGroup (97), Input (95),
DatePicker (92), Tabs (88), Disclosure (86), Calendar (79), SearchField (73), Textarea, TimeField, Modal (56), Table, Sidebar, Switch, Card, Tooltip, etc.
Shared recipe `app/components/ui/field.ts:1-23`. No Toast component (`rg Toast app` finds none). All `app/components/**` = 10525 lines; `app/**` ts/tsx ~ 22000.
setlist has recipes only (`setlist/src/components/ui/*.ts`, 101 lines, tailwind-variants/lite, no RAC wrappers); no shared package.

### 24. Auth UI

Pages: `login` (238), `forgot-password` (103), `reset-password` (144), `verify-email` (96), `magic-login` (141), `accept-invite` (270),
`confirm-delete-account`, `_authed/settings` (126), `_authed/onboarding` (298). No password sign-up page (invitation-only; OAuth buttons on login).
Current user: `useAuth()` = `useSuspenseQuery(authUserQuery)` over server function `getAuthUser` (`app/lib/hooks/useAuth.ts:1-31`,
`app/lib/queries.ts:10-14`); route guards `fetchAuthUser` in `_authed.tsx:9`, `requireAdmin`/`requireStaff` (`app/lib/adminRoute.ts:1-22`).
setlist has login/forgot/reset/settings/delete-account pages of similar purpose (`setlist/src/routes/*.tsx`, 125/94/96/1007/75 lines).

### 25. Error display

One helper: `getErrorMessage(error, fallback)` (`app/lib/errors.ts:1-16`) over stompbox `errorMessage` (`@danielfgray/stompbox/http/client`).
It has 84 uses in 31 files (`rg getErrorMessage app`). Adds the trace id for `InternalError` through stompbox. Setlist wraps the same stompbox function (`setlist/src/components/form.tsx:12-22`).

### 26. Tooling

Scripts: `package.json:5-34` (`dev` = mprocs of 4 procs; `lint` = `ast-grep scan ... && ast-grep test && oxlint .`; no `fmt` script).
`tsconfig.json` has the Effect language service with `deterministicKeys: "error"`; `tsconfig.app.json` second config; `typescript ^7.0.2`.
ast-grep: `sgconfig.yml:1-9` (own `rules/` + `rule-tests/`), 7 rule files identical to the template's (checked with `diff -q`);
copied via `templateCopies` in `package.json:106-109` (the template's `scripts/copyToApp.mjs`). No `.oxlintrc.json` (template has one with Effect presets);
`oxfmt.config.ts` (tailwind class sort). `lefthook.yml:1-17` pre-push: typecheck, lint, `ops signoff`. `patches/@coderline%2Falphatab@1.9.0.patch` (task: patch no longer applies, E).
`scripts/verify` (10 lines) and `scripts/worktree-setup` (11 lines) exist in all 5 apps with small differences.

### 27. Tests

Unit: vitest 5 + `@effect/vitest`, 40 files in `server/test` (11493 lines), in-process HTTP (`server/test/apiHandler.ts:1-28`,
`server/test/framework.ts:1-22`, a `runPlatform` and `testClient` adapter). Worker: `bun test worker/test` (js, 6 files). No pgTAP
(`rg -i pgtap` finds none); DB behaviour is tested through SQL helpers (`server/test/sqlSession.ts:1-69`) and the API. E2E: Playwright
`playwright.config.ts:1-37`, 1 worker, system chromium (`:23`), server = production build with `NODE_ENV=test` (`scripts/e2eServer.ts`);
sign-in through `GET /api/testing/login`, cookie copied into the browser context (`e2e/helpers.ts:243-262`); an auto `browserErrorGuard` fixture fails any console error (`e2e/helpers.ts:157-214`).
Open task: tests should use `@effect/vitest` `layer()`, not `ManagedRuntime` (E).

### 28. Dev environment

`bun run init` = `env:init` + `db:setup` (`package.json:19-22`); `ops dev db up` writes four DB URLs; `scripts/generateEnvFile.ts` fills the rest.
`bun run dev` = mprocs (`package.json:7`). `kysely-codegen` after each current run (`.gmrc.cjs:23`). No pg-sourcerer. `docker-compose.dev.yml` is unused.
`mprocs.yaml` lists a `worker` proc running `bun run worker`, a script that does not exist (E).

### 29. Deploy

`cartridge.json`: one service, `roamancer/v2`, Postgres + Valkey + object store, health `/healthz` (`:18`), migrate prestart with `staged` variant.
`Dockerfile:1-29`: three stages, copies `dist`, `server/main.ts`, `server/shell`, `migrations`, `worker`, `.gmrc.cjs`. Process layout: one Bun process = HTTP + worker.
Design text: `docs/design/runtime.md` (Valkey wait and Stripe pinning).

### 30. Agent docs

`CLAUDE.md` (`AGENTS.md` links to it). Heading `## Backend reference` with the same text as dfg.codes, knowledgebase, postgres.garden:
`CLAUDE.md:30-31` "The backend follows ../effect-web-template. Before you add or change a backend pattern (config, HTTP server, database access, errors, sessions, rate limits, Valkey, realtime, worker, tests), read how the template does it and do the same." (`dfg.codes/AGENTS.md:31-34`, `knowledgebase/AGENTS.md:31-34`, `postgres.garden/CLAUDE.md:32-35` match word for word; the ending sentence differs per app.)
Also copies of the template's `## Heavy runs` (not in this file; global). Stale lines: `CLAUDE.md:34` (does not depend on stompbox), `CLAUDE.md:63-80` (Typed Fetch API), `CLAUDE.md:10` (`typecheck` with `-p tsconfig.app.json`; `package.json:9` runs plain `tsc --noEmit`), the "Key Files" list (not re-checked).

## C. stompbox use

Version `github:DanielFGray/effect-stompbox#v0.6.2` (`package.json:38`). Imports (`rg 'from "@danielfgray/stompbox/'`): `/http` 37, `/visitor` 33,
`/db` 19, `/http/server` 5, `/worker` 4, `/mail` 3, `/http/client` 1, `/delivery` 1. Not used: `/auth`, `/auth/*`, `/checker`, `/testing`,
`/liveview`. The merge `00a286c` says "Adopt stompbox /db, /http, /visitor and /testing" but no file imports `/testing` (the task for v0.6.2 also says "no TestApp use").

Local code that wraps, patches, works around or duplicates a subpath:

- `server/pgTypes.ts:1-52` + `server/pools.ts:1-8`: registers `int8->number`, `time->HH:MM:SS` globally because stompbox's pools build `PgClient` with the default registry (comment `pools.ts:3-6`). Fix `8073de2`.
- `server/databaseLayer.ts:16-22`: provides `Features = []` and a file system only so `Visitor` can read feature directories (comment `:8-15`). Cost of using `/visitor` without `/delivery`.
- `server/visitor.ts:11-19`: `withAuthContext` wrapper that provides `RequestSession` around `Visitor.run`; the same wrapper is likely in other apps (guess).
- `server/addJob.ts:1-28`: `graphile_worker.add_job` through `runnerOn`; selects only the id because the driver cannot decode the composite row (`:13-14`). `rg add_job ../stompbox/src` finds nothing, so stompbox has no helper.
- `worker/email/mailKinds.ts:103-109`: `EmailDelivery.layer({ cap: false })`, comment "no RateLimiter service yet". Task "Cap outgoing mail per address" (draft) is the blocker.
- `app/lib/errors.ts:1-16`: wraps stompbox `errorMessage` to give a fallback and skip `HttpClientError`; commit `60bf069`.
- `shared/api/errors.ts:1-60`: 7 app error classes beside stompbox's 6. `RateLimitError` and `TooManyRequests` both answer 429 and carry only `message` (`:32-35`, `:49-55`); `TooManyRequests` is used only in a test (`app/lib/errors.test.ts:3`) and the boundary list.
- `server/api/guards.ts:10-45` + `shared/api/guards.ts:1-64`: Session/Admin/Staff/Csrf middleware written in the app because `stompbox/auth` is not used. `stompbox/src/auth/Sessions.ts` (177 lines) hashes sessions with sha256 like `server/services/sessions.ts:12-22`; whether the schemas match (`active_student_id` is app-only) is a guess.

## D. Candidates (ranked by size times likelihood a fix must reach other apps)

1. **Rate limiting.** `server/rateLimit.ts:1-107` (rules table, store-down policy, `x-real-ip`) + `server/services/rateLimiter.ts:1-45` (Valkey store, timeout) +
   Valkey client and boot wait in `server/runtime.ts:82-103` and `server/dependencies.ts:1-44`. About 220 lines. Four other copies exist: template (`server/rateLimit.ts` 169, `server/services/rateLimit.ts`),
   postgres.garden (`server/rateLimit.ts`, `server/services/rateLimiter.ts`), setlist (`src/server/httpapi/rateLimit.ts`, `src/server/services/rateLimiter.ts`). Store file ratio vs template 0.94, vs setlist 0.94, vs postgres.garden 0.82. It guards login and mail sending, so a fix (e.g. the `x-real-ip` trust rule, the timeout) must reach every app. Varies: rule names and numbers, key prefix, error class. Destination: stompbox module (`ratelimit`: `makeRateLimit(rules)` + `clientIp`).
2. **In-process API and loopback client.** `server/loopback.ts:1-45`, `server/inProcessApi.ts:1-78`, `app/lib/inProcessCall.ts:1-26`, `app/lib/serverEffect.ts:1-24` (about 175 lines). Copies in template, postgres.garden (`server/loopback.ts`, `server/inProcessApi.ts`), dfg.codes (`server/inProcessApi.ts`). Text ratio vs template: loopback 0.57, inProcessApi 0.24 (same job, different shape), so the copies have already drifted (template origin is `https://api.internal`, dfg.rocks `http://api.internal`: `loopback.ts:14`; the template's comment says a Secure cookie jar needs https). It carries the cookie and `x-real-ip` forwarding, a security surface. Varies: the `Contract`, forwarded headers. Destination: stompbox `/http/server` (loopback + `InProcessApi.make(Contract, headers)`).
3. **Feedback record and endpoint.** `shared/feedback.ts:1-32`, handler `server/api/public.ts:73-107`, `app/components/Feedback.tsx:1-160`, rate rule `server/rateLimit.ts:28`, test `server/test/feedback.test.ts:1-188` (about 400 lines). Three copies: postgres.garden (`server/services/feedback.ts`, `shared/api/feedback.ts`), setlist (`src/server/httpapi/feedback.ts`, `src/api/feedback.ts`, `FeedbackDialog.tsx` 197). Visible drift: dfg.rocks and postgres.garden mark the log record `event: "feedback"` and write `""` for missing fields (`public.ts:98-105`); setlist marks `feedback: true` and omits missing fields (`setlist/src/server/httpapi/feedback.ts:21-30`) although all three comments claim one shared OpenObserve stream. Varies: user-id source, rate-limit hook, dialog styling. Destination: stompbox module (record schema, `recordFeedback`, honeypot), dialog stays per app or goes to the template.
4. **Health endpoint.** `shared/api/health.ts:1-36` + `server/api/health.ts:12-39`. All five apps have one (`effect-web-template/server/health.ts` 73, `postgres.garden/server/health.ts` 76, `setlist/src/server/httpapi/health.ts` 78, `dfg.codes/server/health.ts` 51, `knowledgebase/server/src/health.ts` 50). Small (75 lines) but a platform contract (`{status, commit}` / 503 `{status:"error", failed}`). Varies: the check list (pool, worker, Valkey). Destination: stompbox `/http/server`.
5. **Boot helpers and tracing.** `server/dependencies.ts:1-44` (wait with retry, `DependencyUnavailable`; ratio vs template 0.76, vs postgres.garden 0.62), `server/tracing.ts:1-17` (OTLP; ratio vs dfg.codes 0.73), `server/app.ts:1-25`. About 90 lines, 3+ copies, and the "Copy the template's tracing" task already asks for more copying. Varies: service name. Destination: stompbox `/http/server` or a new `/boot`.
6. **Testing API login/clear/mailTo core.** `server/api/testing.ts:1-510`, `server/services/testing.ts:1-826`: about 1300 lines, of which the generic part is login (cookie) plus clear plus mail capture (guess: 150 lines); the rest is seeding specific to lessons/billing. Four dialects exist (`/testing/login` here, `/login` in setlist and postgres.garden, `createUser` in template). Destination: stompbox `/testing` (it holds only `TestApp`, 234 lines, and nothing here uses it).
7. **Form helper that maps `InvalidOperation.issues` to fields.** Absent here; template has `app/forms.ts:1-104`; setlist has its own `fieldError` (`setlist/src/components/form.tsx:29`), dfg.rocks `app/lib/form.ts:1-11`. Destination: template or a stompbox `/http/client` React-free helper `fieldIssues(error)`. Fix would reach 3 apps.
8. **Browser error guard Playwright fixture.** `e2e/helpers.ts:157-214` (about 60 lines, app-specific allowances inside). postgres.garden has its own helpers (418 lines) with `pageerror`. Destination: template `e2e/support.ts` (116 lines) as a parameterized fixture.
9. **Realtime outbox service.** `server/services/realtime.ts:1-378`, `server/api/realtime.ts:9-40`, `app/lib/hooks/useRealtimeSync.ts:1-55`, migration `000003-realtime-outbox.sql`. Template has `server/services/realtime.ts` (244). Similarity not measured (the one rough count I made was only an upper bound; guess: near the template). Varies: topic-to-query-key mapping and recipients (about 120 lines app-specific, `realtime.ts:21-207` in the first-pass numbering). Destination: stompbox module with a mapping parameter.
10. **Error classes.** `shared/api/errors.ts:6-60`: `Locked` (423), `TooManyRequests` (429), `PayloadTooLarge` (413), `BadGateway` (502), `Denied` (400). `Locked` and `TooManyRequests` also in template (`shared/errors.ts:83,95`), postgres.garden (`shared/errors.ts:20,97`), setlist (`src/api/errors.ts:20`, `rate-limit.ts:9`), knowledgebase (`shared/src/errors.ts:45`). About 40 lines. Destination: stompbox `/http` (the module header says it owns the generic classes).
11. **Session hashing and token** (`server/services/sessions.ts:12-60`, about 50 generic lines of 285). Parallel code in `stompbox/src/auth/Sessions.ts` and postgres.garden/knowledgebase. Fix would be security-relevant, but the app's table differs; adoption is a refactor, not a copy. Guess.
12. **pg type codecs** `server/pgTypes.ts:1-52`. Only this app has them (rg finds no `PgTypes` elsewhere). Destination: stompbox `/visitor` pool option. Small; the bug returns for any app that reads `int8` or `time`.
13. **Tooling copies.** Rules (7 files + 7 tests, identical to template) already handled by `templateCopies`. `scripts/verify`, `scripts/worktree-setup`, `scripts/generateEnvFile.ts`, `scripts/testDatabase.ts` have versions in each app (8-80 lines); `scripts/dbEnsure` exists in 4 other apps but not here. Destination: convention + template.
14. **UI kit** (`app/components/ui`, 1585 lines): the only RAC kit in the five apps; setlist and dfg.codes use RAC directly without a shared wrapper. Only worth sharing if a second RAC app appears. Destination: none yet (guess: template).

## E. Pain points

TODO/FIXME/HACK in code: none (`rg 'TODO|FIXME|HACK|XXX'` outside migrations, generated and lock files finds 0 hits).

Open tasks (`tasks list -p dfg.rocks`) about duplication, drift or a missing shared piece:

- "Copy the template's /healthz logging, request tracing, DevTools-on-OTLP and dependency wait" (ts-90bed3): partly done. `server/dependencies.ts` and the health endpoint exist; traces and DevTools do not (`server/tracing.ts` is logs only). The task text says `/healthz` is a TanStack route `app/routes/healthz.ts`; that file does not exist. Stale.
- "Errors, safe database messages and tracing per the template standard" (ts-3e6504) and "dfg.rocks: failures on stompbox /http..." (ts-acebfe) and "Port the template's DatabaseError and dbErrors model" (ts-242fec): their goals landed (`server/dbErrors.ts:12`, no `HttpError`; `server/pgErrors.ts` is gone). Tasks still open or proposed.
- "Move dfg.rocks to stompbox v0.6.2 before the next deploy" (ts-bb58ed): lockfile done (log 2026-12-06); remaining item is the staged deploy.
- "Cap outgoing mail per address, as effect-web-template's sendEmail does" (ts-d150fd): blocked by `cap: false` (`worker/email/mailKinds.ts:106`).
- "With Valkey down at boot, the server does not open its port" (ts-7d1b4e): done in `server/dependencies.ts:27-34` and runtime.md; task open.
- "Check whether toServerFunctionPayload is still needed" (ts-7587e1): the file `app/lib/serverFunctionPayload.ts` no longer exists. Stale.
- "Centralize HttpApi authentication, role, and CSRF middleware" (ts-ed5d76): `Session`/`Admin`/`Staff`/`Csrf` exist (`shared/api/guards.ts`), so mostly done; the task text cites `server/routes/*` which are gone. Stale.
- "Tests use @effect/vitest layer() ... not runPromise or ManagedRuntime" (ts-71817a): `server/test/api.test.ts` and `server/test/apiHandler.ts:1-28` still use `ManagedRuntime`. Open.
- "Concurrent test runs in two dfg.rocks checkouts reset each other's test database" (ts-0308c7): missing shared piece (per-checkout test DB). `package.json:26-28` now queues through `ops dev db test`; the task remains open.
- "Dev server leaks Postgres pools on every server file edit" (ts-6ccc54): workaround absent; likely shared with any Start-hosted app. Not re-verified after the shell rewrite.
- "Server function getAuthUser round-trips its state through JSON" (ts-a1c477), "Use one TanStack Query resource per server-state domain" (ts-c9994d), "Replace unchecked server-function serialization with schema DTOs" (ts-7b4be7): the client-state pattern (`app/lib/auth.ts:46-65`, `queries.ts`) is app-local and not shared.
- "16 files fail oxfmt --check, and nothing runs the formatter" (ts-b06dc8): no `fmt` script and no `.oxfmtrc` (config is `oxfmt.config.ts`); latest commit `26e7131` formatted with oxfmt, so the task is likely partly done.
- "Realtime: replay missed events on SSE reconnect" (ts-c99ecf, proposed): `server/services/realtime.ts` starts from the current max id; client invalidates everything on reconnect (`useRealtimeSync.ts:29-35`).
- "Point CLAUDE.md at roamancer instead of server-ansible" (ts-7fa5ff); `docs/design/runtime.md:3` still says server-ansible (`../server-ansible`).
- "AlphaTab ... patch has not applied" (ts-8788d7) and "alphatab pointer-capture patch no longer applies" (ts-231f3e): `patches/@coderline%2Falphatab@1.9.0.patch` is a workaround for a dependency; not shared.
- "Decide CSRF guard on every signed-in mutation" (ts-724025, proposed): the `Csrf` guard accepts any `X-Requested-With` value (`server/api/guards.ts:31-39`); the other surveyed apps do not have it (`rg -i x-requested-with` finds it only in knowledgebase scraper).

Drift I found that no task names:

- `mprocs.yaml:3-13` runs `tsgo ... -p tsconfig.app.json` and `bun run worker`; `package.json` has no `worker` script.
- `CLAUDE.md:34`, `:63-80`, `:10` (see row 30).
- `shared/api/errors.ts:32-35` and `:49-55`: two classes for the same 429.
- 8 SQL error codes not in `server/dbErrors.ts:13-25` (row 6).
- `docs/design/runtime.md` says worker tasks read `process.env` and cites server-ansible.
