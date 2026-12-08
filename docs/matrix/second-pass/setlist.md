# setlist (package giglist): second pass

Read at `../setlist` HEAD `e448b93` (clean tree; first pass was `5775660`,
2026-10-29; 184 commits between). Paths are repo-relative to setlist unless
they start with `stompbox/` or `template/` (= `../effect-web-template`).
Line numbers come from `nl -ba` or `rg -n` at this HEAD. Anything marked
"guess" has no primary source. Installed `node_modules` is stale: `effect`
4.1.3 and stompbox 0.2.0 are installed, but `bun.lock:634` resolves
`effect@4.2.0` and `bun.lock:160` resolves stompbox to commit `13ca9ef`
(tag v0.6.2). I cite `package.json` and `bun.lock`, not `node_modules`.

## A. Changes since the first pass (rows 1-19)

Many first-pass paths are gone or renamed: `src/server/effect-kysely.ts` and
`services/pg-error.ts` (deleted by `152e50b`, `105adb5`), `generated/queries.ts`
(deleted), `worker/main.ts` and `worker/email/send-email.ts` (now
`worker/worker.ts`, `worker/job.ts`, `worker/email/emailDelivery.ts`),
`src/server/telemetry.ts` (now `src/server/tracing.ts`), `.gmrc` (now
`.gmrc.cjs`), `migrations/current/2-null-safe-auth.sql` (committed into
release 2, `000002-release-2.sql:198,318`), `src/api/contracts.ts` (1531 lines,
now 29 lines plus one file per group).

1. **Runtime and HTTP**: changed. Same Bun + `HttpApi`, 12 groups
   (`src/api/contracts.ts:15-27`, +`FeedbackApiGroup`) behind a
   `FailureBoundary` middleware (`contracts.ts:29`). Wiring moved to
   `src/server/runtime.ts:120-137` (`ServerLive`); entry is `src/server/main.ts:34-43`.
   Route is `GET /healthz`, not `/api/health` (`src/server/httpapi/health.ts:37`;
   `cartridge.json` healthCheck). The worker runs in this process
   (`runtime.ts:127`). Commit `105adb5`, `3c51bc8`.
2. **Versions and data stack**: changed. `package.json` now: effect `^4.2.0`,
   `@effect/sql-pg ^4.2.0`, `@effect/platform-bun ^4.2.0`, kysely `^0.29.8`,
   graphile-migrate `^2.0.0-rc.6`, graphile-worker `^0.18.0`, typescript `~7.0.2`
   (`package.json:48,54,56-57,60,93`). The local Kysely port is gone. Statements run
   through the stompbox `/db` runner (`exec/all/maybe/one`) via `ownerDb` and
   `visitorDb` (`src/server/db.ts:21,28`); `152e50b`. `kysely-codegen` is still a
   dependency (`package.json:61`) with no script.
3. **Config and env**: changed little. `Config` per use site; `nodeEnv` is now
   one shared module (`src/server/config.ts:1-10`). `process.env` remains in 5
   worker tasks (`VITE_ROOT_URL`, e.g. `worker/tasks/user__forgot_password.mjs:41`)
   and two scripts. New: `GIT_COMMIT` (`health.ts:18`), `PLACES_URL`
   (`services/places.ts:22`), `RATE_LIMIT` (`httpapi/rateLimit.ts:72`),
   `VALKEY_KEY_PREFIX` (`services/rateLimiter.ts:24`). `.gmrc.cjs` reads
   `DATABASE_OWNER` from env (`.gmrc.cjs:3-4`). `scripts/generateEnvFile.ts:51-52`
   still writes `RESEND_API_KEY` (no reader) and an `ADMIN_EMAIL` default that is
   a real personal address (public-by-default leak, guess: unintended).
4. **Pools and roles**: changed. Hand-written pools and `withAuthContext`
   internals are replaced by stompbox `/visitor`: `ApiPool`, `OwnerPool`,
   `Visitor.run`, and a role-contract check at boot (`runtime.ts:88-91`;
   `db.ts:45-56`; `b1b6830`). The per-request 503 for a refused role switch is gone.
5. **Typed handles**: changed. `ownerDb` / `visitorDb` runners; `visitorDb`
   requires `VisitorTransaction`, so a visitor query outside a request does not
   compile (`db.ts:21-28`). `generated/DB.ts` is still hand-maintained
   (`generated/DB.ts:1-4`).
6. **DB error mapping**: changed. Per-service `Effect.catch` on codes is replaced
   by one table, `DatabaseAnswers.make({codes, constraints})`, from stompbox
   (`src/server/dbErrors.ts:24-45`), plus `onSqlState` for service-local cases
   (16 uses in `services/auth.ts`, `services/bands.ts`). Standard codes get fixed
   text from stompbox. Fixes `af40975`, `105adb5`. The 8-character rule is enforced
   by `NewPassword` in the payload (`src/api/auth.ts:41,46,67,106`), and `WEAKP`
   maps to `PasswordTooWeak` (`dbErrors.ts:31`); task ts-a43f6f ("enforce password
   policy") is therefore stale.
7. **Migrations and codegen**: changed. Four committed files:
   `000001-release-1.sql`, `000002-release-2.sql` (null-safe auth, `:198,318`),
   `000003-release-3.sql` (invitation codes), `000004.sql` (gig lat/long);
   `migrations/current/1-current.sql` is empty ("-- Enter migration here").
   The production migrate step exists (`cartridge.json:17-32`, script `migrate`,
   `package.json:25`; `703a1ac`). `generated/queries.ts` deleted.
8. **Sessions and cookies**: unchanged in shape (bare uuid, `session` cookie,
   `src/server/httpapi/session.ts:34-60`, cookie policy `session.ts:73-81`).
   Expiry is now enforced: the lookup checks `last_active` within 30 days and
   slides it hourly (`session.ts:38-47`); nightly cleanup is
   `worker/tasks/maintenance__cleanup.mjs`. Moving onto stompbox `/auth` Sessions
   (hashed token, `__Host-session`) is proposed, not started (task ts-c46159).
9. **Password auth**: unchanged in design (SQL functions, bcrypt). The NULL-hash
   fixes are now committed (`000002-release-2.sql:198,318`, `dd69022`).
10. **OAuth**: unchanged. No TypeScript; graphile-starter SQL still present.
11. **Authorization**: unchanged in design (RLS on `band_id`); release 3 changed
    invitation functions (`000003-release-3.sql:56,138`). `songs.created_by` visitor
    insert is an open task (ts-be6a07).
12. **Rate limiting**: changed. Files moved to `src/server/httpapi/rateLimit.ts`
    (152), `httpapi/clientIp.ts` (21), `services/rateLimiter.ts` (47),
    `src/api/rate-limit.ts` (22). Rules are now a `limits` object typed
    `satisfies { [Name in LimitedEndpoint]: Rule }` (`rateLimit.ts:37-53`), so a
    renamed endpoint fails to compile. Four new rules: `joinByInvitation`,
    `invitationPreview`, `suggestVenues`, `submitFeedback`. The client IP still
    hard-codes `x-real-ip` (`rateLimit.ts:128`); the template reads
    `TRUSTED_PROXY_HEADER` (`template/server/clientIp.ts`). Valkey prefix now from
    `VALKEY_KEY_PREFIX` (`rateLimiter.ts:24`).
13. **Realtime**: unchanged (in-process `LiveHub`, now `services/liveHub.ts`).
    LISTEN/NOTIFY is still a proposal (ts-c48b32; it names a file that no longer
    exists, `setlist-hub.ts`).
14. **Worker and mail**: changed. The worker runs inside the server process
    (`worker/worker.ts:20-38`, `runtime.ts:127`); `/healthz` reports `isRunning`.
    `worker/job.ts` (73) and `worker/email/mailer.ts` (173) and
    `emailDelivery.ts` (118) are copies of stompbox subpaths (see C). SES provider
    still present (`mailer.ts:4,106`; task ts-7a9f02 proposes removal). Provider
    default names differ from stompbox: `development` here, `ethereal` there.
15. **Tests**: changed. A third harness: vitest `api` project, in-process via
    `HttpRouter.toWebHandler` (`src/server/test/apiHarness.ts:11-29`), 1033 lines in
    `src/**/*.api.test.ts`, on the `_test` database (`globalSetup.ts:20-31`).
    38 test files under `src` and `worker` (the api tests among them); 29 Playwright specs (5157 lines). Playwright now starts
    its own API on port 3920 and the preview client, never reuses a server
    (`playwright.config.ts:46,53`; `MAIL_PROVIDER=capture`).
16. **Telemetry**: changed. `TracingLayer = DevToolsLive.pipe(provideMerge(OtlpLive))`
    (`src/server/tracing.ts:37`) with `RequestSpanHeaders` (`:45`): same as the
    template's, with a hard-coded service name `giglist` instead of `package.json`.
    Task ts-3d49be (copy template healthz logging, probe tracing) is open and partly
    done: DevTools-on-OTLP is in.
17. **API contract**: changed. One file per group under `src/api/*.ts`
    (auth 263, bands 263, setlists 221, gigs 188, ...); client still
    `HttpApiClient.make` (`src/api/client.ts:97`).
18. **Deployment**: changed. `apiVersion roamancer/v2` (`cartridge.json:2`); one
    service `giglist-api` only (worker dropped); migrate task
    (`cartridge.json:17-32`); health `/healthz`; the page half ships separately by
    `scripts/releasePages.sh` (108 lines) to a static host. `Containerfile` still
    names a base image that exists on no host (ts-df26c6, ts-e4b8b9).
    `docs/deploy.md` is partly stale (ts-ce6224, ts-8e4509).
19. **App-only**: new since first pass: venue map search `services/places.ts`
    (107, Photon), feedback endpoint `httpapi/feedback.ts`, the chart/score/click
    code moved out into the `gigbag.js` kit (`package.json:55`; 34 src files import
    it), a sanitised user-written HTML theme engine (`components/band-theme.ts`).

## B. New rows

20. **Frontend stack**: present. Vite SPA, no SSR: `createRoot` +
    `RouterProvider` (`src/main.tsx:16-18`), React 19, `@tanstack/react-router`
    file routes with `TanStackRouterVite()` (`vite.config.ts:57`), Tailwind 4 via
    `@tailwindcss/vite`. Build `vite build`, preview `vite preview` proxies `/api`
    (`vite.config.ts:32-48`). **Doc drift**: `CLAUDE.md:7` says "TanStack Start ...
    SSR, TanStack DB" and `CLAUDE.md:8,33` say `@effect/sql-kysely`; the code has
    neither. `@tanstack/react-db` and `@tanstack/query-db-collection`
    (`package.json:49-50`) are installed and imported nowhere in `src`. Dead
    Start remnant: `src/router.tsx:4-17` (`getRouter`, a second `Register`
    declaration beside `main.tsx:11`); nothing imports it.
21. **Server state**: present, no cache library. `src/api/client.ts` (463 lines)
    builds `HttpApiClient.make(GigListApi)` once (`:97`), runs each call on a
    `ManagedRuntime.make(FetchHttpClient.layer)` (`:83`), and exposes 78
    hand-written wrappers of the shape `run(api.pipe(Effect.flatMap(c => c.group.endpoint(...))))`
    that reject on failure (`:91`). Reads happen in router `loader` /
    `beforeLoad` (root loads `auth.me()` and `bands.list()`,
    `src/routes/__root.tsx:16-19`). Invalidation is `router.invalidate()`: 32 calls in 15
    files. No TanStack Query. Task ts-2b6a74 (each navigation fetches me/bands twice) is open.
    Realtime is a hand-written `EventSource` hook (`src/components/live.ts:28-95`).
22. **Forms**: `@tanstack/react-form` (13 `useForm` sites), validated by
    `S.toStandardSchemaV1(<contract payload>)`, so the browser form and the API share
    one schema (`src/routes/login.tsx:25-27`). API errors do NOT map to fields: each
    form catches and shows one form-level banner `setServerError(errorMessage(e))`
    (`login.tsx:37,60`; 10 files use `serverError`). `rg issues` over
    `src/components` and `src/routes` finds nothing, so the server's `InvalidOperation.issues`
    list is not read. The template's `fromError` (`template/app/forms.ts:67`) does map issues
    to fields (differs).
23. **UI kit**: `react-aria-components` 1.22.1 in 13 files (Nav, BandSwitcher,
    FeedbackDialog, SwitchField, form.tsx, ChartViewToggle, ...), `tailwind-variants/lite`
    recipes in `src/components/ui/{button,field,card,chart,hover-bar,score-host}.ts`
    (101 lines), Tailwind 4, one `src/styles/app.css` (133). No shared `Modal`, `Toast`,
    `Layout` or `Button` component: `form.tsx` (244 lines: `TextField`, `TextAreaField`,
    `NumberField`, `SelectField`, `SubmitButton`, `errorMessage`, `fieldError`) is the whole
    field kit; buttons and links are class strings (`button.ts` recipe plus 15 hand-written
    `bg-[var(--color-amber-accent)] text-zinc-950` uses in 12 files, 12 uses of the same link
    class in 10 files). Epic ep-d47e99 plans the Adobe React Aria Tailwind starter in
    `ui/`; its "3 of 70 files" count is stale (13 files now). Overlay popover class is
    duplicated (ts-d8fc36).
24. **Auth UI**: pages `login`, `signup`, `forgot`, `reset`, `verify-email`,
    `delete-account`, `settings` (1007 lines, emails/password/profile/bands),
    `invitations/accept` under `src/routes/`; `SignupForm.tsx` (127). Current user: root
    `beforeLoad` returns `{user, bands}` as route context, `AuthProvider`/`useAuth` read
    it (`src/components/AuthContext.tsx:12-26`, `__root.tsx:16-19,37-47`). After sign-in the
    page calls `router.invalidate()` then navigates (`login.tsx:34-35`). `safeRedirect`
    guards `?redirect` (`src/components/safe-redirect.ts:5-9`).
25. **Error display**: one text helper, many banners. `errorMessage` in `form.tsx:22` wraps
    stompbox `errorMessage` (`form.tsx:12`), which adds the trace id of `InternalError`.
    The red banner markup is hand-repeated in 12 places (`rg -c "rounded-md bg-red-500/10"`:
    settings 6, login, forgot, reset, SignupForm, FeedbackDialog, band/new, invitations/accept).
    Root error boundary at `__root.tsx:20-33`.
26. **Tooling**: `package.json` scripts `typecheck` (`tsc --noEmit`, `@effect/tsgo`
    patched via `prepare`), `lint` = `oxlint --type-aware && ast-grep scan src scripts worker`
    (`package.json:27`; no `ast-grep test`, unlike the template), no formatter script or
    config (task ts-b3b469; semicolons are mixed, e.g. `src/server/main.ts` vs `runtime.ts`).
    `.oxlintrc.json` extends the tsgo recommended preset, `unstable-api-usage` off.
    `tsconfig.json` has `deterministicKeys: error`. `sgconfig.yml`: `rules/` (7 rules) and
    `rule-tests/` are byte-identical to the template (checked with `diff -q`) and listed in
    `package.json` `templateCopies` (`:100-103`), synced by `template/scripts/copyToApp.mjs`.
    `lefthook.yml` has only `pre-push: ops signoff` (`lefthook.yml:2-8`); template runs
    typecheck + lint. `scripts/verify` (9 lines) runs typecheck, lint, `test:unit` (no
    production build, ts-e7d5f6). `patches/` holds one alphaTab patch (300 lines).
27. **Tests**: (a) vitest `unit` (colocated, `src/**/*.test.ts`) and `api` projects
    (`vitest.config.ts`); (b) 29 Playwright specs on built client, 4 workers, each test
    names its users `test_<run>_w<n>_<i>` and signs in by POST `/api/testing/login`
    (`tests/helpers.ts:60-77`); e2e reads email tokens from the DB via testing endpoints
    (`src/api/testing.ts:75-93`), not from the mail capture (the template's `mailTo`); (c) SQL
    RLS checks, plain psql files not pgTAP, `tests/db/run.sh` (40 lines) with `*-owner.sql`
    and `*-rls.sql`. The user chose not to adopt stompbox `TestApp` (ts-d2211c).
    Task ts-eebf4a (use `@effect/vitest layer()`) names files that were renamed.
28. **Dev environment**: `scripts/generateEnvFile.ts` (115), `dbEnsure.ts` (86), `dbSetup.ts`
    (13), `worktree-setup` (14); `ops dev db up` provisions databases and Valkey; `docker-compose.yml`
    runs only Valkey on 6380. No mprocs (the template uses it; `dev` is `run-p`,
    `package.json:20`). The scripts are TypeScript rewrites of the template's `.mjs`
    (`template/scripts/{dbEnsure,generateEnvFile}.mjs`, 59 and 133 lines). Codegen: none.
    `dev` still runs two workers (ts-b56ad3).
29. **Deploy**: `cartridge.json` (one service, migrate task, response headers incl. CSP with a
    script hash that must match `index.html`, ts-08e31d), `Dockerfile` (bun 1.4.4, runs from
    source), `Containerfile` + `scripts/releasePages.sh` for the static page half,
    `scripts/checkProduction.sh` (62 lines, header checks).
30. **Agent docs**: `AGENTS.md` is 7 lines ("Rule: borrow and cite"); the real file is `CLAUDE.md`
    (96 lines; AGENTS.md is a separate file, not a symlink, unlike dfg.rocks).
    `CLAUDE.md:14` "The backend follows ../effect-web-template. Before you add or change a
    backend pattern ..." and `CLAUDE.md:25` "When the template has no pattern for what you need,
    stop and ask the user ..." are the same paragraphs as `postgres.garden/CLAUDE.md:32,38`,
    `knowledgebase/AGENTS.md:31,37`, `dfg.codes/AGENTS.md:31,39`, `dfg.rocks/CLAUDE.md:30,36`
    (found by `rg`). `CLAUDE.md:7-8,33` are stale (see row 20).

## C. stompbox use

Version `github:DanielFGray/effect-stompbox#v0.6.2` (`package.json:45`; lock commit `13ca9ef`).
Imports (`rg`): `/http` (`api/failure-boundary.ts:1`, `api/errors.ts` comment,
`dbErrors.ts:2`, `form.test.ts:5`), `/http/server` (`runtime.ts:31`, `dbErrors.ts:1`, 2 tests),
`/http/client` (`components/form.tsx:12`), `/db` (`session.ts:3`, `health.ts:4`, services, tests),
`/visitor` (`db.ts`, `session.ts`, `health.ts`, `runtime.ts`, `testing.ts`), `/delivery`
(`runtime.ts:4`, test). Not imported: `/auth`, `/mail`, `/worker`, `/testing`,
`/checker`, `/liveview`. The merge title of `fabd585` says "Adopt /visitor and /testing"; no file
imports `/testing`.

Local code that duplicates or works around a stompbox subpath:

- **Duplicates `/worker`** (present at v0.6.2: `git ls-tree v0.6.2 src/worker`).
  `worker/worker.ts:40-127` is `stompbox/src/worker/Runner.ts` (`runWorker`, `stop`,
  `graphileLevels`, even the `completeJobBatchDelay` comment, `worker.ts:77-82`).
  `worker/job.ts:6-73` is `stompbox/src/worker/Job.ts` (`WorkerError`, `JobInfo`, `traced`,
  `effectTask`, `promiseTask`). The same `completeJobBatchDelay` fix exists in three copies
  (template `worker/worker.ts`, stompbox `Runner.ts`, setlist); a fix to one will not reach
  the others.
- **Duplicates `/mail`** (present at v0.6.2). `worker/email/mailer.ts:8-30` (`MailMessage`,
  `MailDeliveryError`, `SmtpSettings`), `:31` `MailCapture`, `:48` `Mailer`, `:79` ethereal,
  `:133` cloudflare equal `stompbox/src/mail/Mailer.ts`. `emailDelivery.ts:47-118` is
  `stompbox/src/mail/EmailDelivery.ts`, including the 5-per-hour cap and the exempt
  `account_activity` notice (`emailDelivery.ts:111,118`; stompbox `MailKind`/`defaultCap`,
  `EmailDelivery.ts:49,107`). Differences: SES provider (unused in production, ts-7a9f02),
  provider names, and a fixed `QueuedEmail` union instead of stompbox `queuedEmail(kinds)`.
- **Workaround for `/delivery`**: `runtime.ts:84-90` provides `Features` as an empty list
  because graphile-migrate, not stompbox's delivery runner, owns the schema (`runtime.ts:4`).
- **Parallel to `/auth`**: sessions, passwords, and cookie are the graphile-starter design
  (bare uuid in `app_private.sessions`), not stompbox `Sessions` (hash of `<id>.<secret>`,
  `stompbox/src/auth/Sessions.ts:17-24`). Move is task ts-c46159 (size 5, invalidates sessions).
- **Parallel to `/testing`**: own harness `src/server/test/apiHarness.ts` (34), by decision (ts-d2211c).
- Runner use is fine: `ownerDb`/`visitorDb` wrap stompbox `/visitor` runners; `session.ts:17` and
  `health.ts:26-27` use `runnerOn` over a pool.
- Local copies of stompbox's `errorMessage` need: none; `form.tsx:22` wraps it (string case).

## D. Candidates (ranked: size x chance a fix must reach other apps)

Split 1: code that duplicates an existing stompbox subpath (adoption, no new module).
Split 2: no shared home yet.

**Split 1 (adopt what exists)**

1. `worker/email/mailer.ts:1-173`, `worker/email/emailDelivery.ts:1-118` (291 lines):
   mail providers and templated delivery with a per-address cap. Varies: template list and
   `QueuedEmail` kinds, `EMAIL_FROM` default, project name. Destination: delete, use
   `@danielfgray/stompbox/mail` (v0.6.2 has it). Highest value: a verbatim copy of a module
   stompbox already owns, and the SES/provider-name differences are already drift.
2. `worker/worker.ts:40-127`, `worker/job.ts:1-73` (160 lines): graphile-worker runner and
   Effect task adapters. Varies: task dir, crontab path, `send_email` registration. Destination:
   delete, use stompbox `/worker` (`runWorker`, `effectTask`, `promiseTask`). A shutdown bug
   fix (`completeJobBatchDelay`) must reach all copies.
3. `src/server/httpapi/session.ts:13-81` and the SQL it calls (about 110 lines of app code
   plus the migrations): session cookie and lookup. Destination: stompbox `/auth` Sessions
   (task ts-c46159). Changes cookie name, token format, table; hash-at-rest and `__Host-`.
   This is a migration, not a copy; value is high because a session fix would reach every app.

**Split 2 (no shared home)**

4. `src/server/httpapi/rateLimit.ts:1-152`, `httpapi/clientIp.ts:1-21`, `services/rateLimiter.ts:1-47`,
   `src/api/rate-limit.ts:1-22` (about 240 lines; same files in the template and postgres.garden,
   which has `server/rateLimit.ts` and `clientIp.ts`): rate-limit middleware, store layers, IPv6
   /64 network key. Varies: the `limits` table and endpoint names, the session service.
   Proof of drift: setlist hard-codes `x-real-ip` (`rateLimit.ts:128`) while the template reads
   `TRUSTED_PROXY_HEADER`. Destination: stompbox module (guess: `/ratelimit`) with the rules
   table as a parameter.
5. `src/server/httpapi/health.ts:1-78` (guess: 3 apps, `rg` shows `healthz` in postgres.garden,
   dfg.rocks): the platform `/healthz` contract, with 2-second timeout and worker flag. Varies:
   which pools and services are probed. Task ts-3d49be shows setlist is behind the template's
   probe-logging and untraced-probe fixes. Destination: stompbox module taking a list of checks.
6. `src/server/main.ts:11-32` (Valkey client with `maxRetries`, `enableOfflineQueue: false`,
   boot-time connect) is the template's `main.bun.ts` block (diff shows the same options and
   comment). Task ts-03dcfc says the template changed again. Destination: stompbox
   (guess: `/valkey`), parameter `VALKEY_URL`.
7. `src/server/tracing.ts:1-50` (guess: copies in dfg.rocks, dfg.codes, postgres.garden, found
   by `rg OtlpSerialization`). Varies: service name (here fixed `giglist`, template reads
   `package.json`). Destination: stompbox module or template convention.
8. `src/server/test/testDatabase.ts:1-33`, `setup.ts:1-7`, `globalSetup.ts` reset part
   (`:19-31`): test-database env pinning and recreate. Same names in template and in all four
   other apps (`rg testDatabaseEnv`). Varies: Photon stand-in in `globalSetup.ts:32-52`
   (app-only). Destination: stompbox `/testing` helper (guess).
9. `scripts/generateEnvFile.ts:1-115`, `scripts/dbEnsure.ts:1-86`, `scripts/dbSetup.ts`,
   `scripts/worktree-setup`: TypeScript forks of the template's `.mjs`. Varies: field list.
   Destination: template (`copyToApp.mjs` already syncs `rules/`; extend `templateCopies`).
10. `src/components/form.tsx:1-244` (field kit + `errorMessage` + `fieldError`), and
    `src/components/safe-redirect.ts:1-10` (equal to `template/app/redirect.ts:11-16`). Varies: classes,
    `data-pwid`. There is no shared form-error-to-field mapping; setlist shows only form-level banners.
    Destination: template (`app/forms.ts` has the field mapping setlist lacks) and a convention for one
    error banner component (12 hand-repeated sites).
11. `src/api/client.ts:83-463`: 78 hand wrappers around `HttpApiClient`. Varies: the contract.
    Destination: convention (call `api.group.endpoint` through one `run`), not a module.
12. `rules/` and `rule-tests/` (identical to template) and ts-24eafb (move to an installed pack
    `rules/effect-ts`): destination already exists (`templateCopies`); only note that the convention
    is split between two mechanisms.
13. `src/components/stored-setting.ts:1-67` (localStorage store with `useSyncExternalStore`) and
    `src/components/live.ts:28-95` (reconnecting SSE hook with silence watchdog): generic apart
    from `ROOM_API` (`live.ts:13`). Guess: only setlist needs them; keep.

## E. Pain points

TODO/FIXME/HACK/XXX comments: none in `src`, `worker`, `scripts`, `tests`, `rules`, `docs`
(`rg -n "TODO|FIXME|HACK|XXX"` returned nothing). Open tasks (157 not done of 345; `tasks list -p
setlist --json`), those about duplication, drift, a missing shared piece, or a workaround:

- ts-c46159 (proposed): move sessions onto stompbox auth Sessions; cookie, table, RLS SQL change.
- ts-3d49be (open): copy the template's `/healthz` logging, request tracing, DevTools-on-OTLP,
  dependency wait. Drift from the template.
- ts-03dcfc (open): Valkey down at boot should not stop the port opening, "as the template does".
  Depends on a template task (ts-02fd37).
- ts-4d61ad (open): `mailer.ts:48-65` picks four providers in one `make`; use `Layer.unwrap`.
  (The same file duplicates stompbox `/mail`, so adopting stompbox closes it.)
- ts-7a9f02 (proposed): drop the unused SES provider (`mailer.ts:4,106`).
- ts-d2211c (draft): run stompbox checks C1-C8 in one API test, as dfg.codes does.
- ts-b3b469 (open): no formatter config; an agent's formatter reflowed six files.
- ts-24eafb (open): move the ast-grep rule pack under `rules/effect-ts`, installed from a skill;
  "copies kept by hand drift: postgres.garden's already differs".
- ts-d8fc36, ep-d47e99 (open): RAC overlays and a shared `ui/` kit; popover class duplicated at
  `VenueField.tsx:55` and `routes/band/$bandId/gigs/$gigId.tsx:338`.
- ts-2b6a74 (open): every navigation fetches me and bands twice (no client cache).
- ts-b56ad3 (open): `dev` starts a second worker beside the in-process one.
- ts-fefba2 (open): EffectKysely has no typed path for raw SQL. Stale in part: it cites
  `src/server/effectKysely.ts` and `test/probe.ts`; the first file no longer exists (`152e50b`).
- ts-7d70f3, ts-f3927f, ts-9d50d0, ts-eea06e, ts-db1483, ts-b401ca (Playwright shares ports, a
  hand-copied `.env`): `playwright.config.ts:46,53` now sets `reuseExistingServer: false`, so the stale-
  server half is fixed; the `.env`-per-worktree capability gap (`scripts/worktree-setup`) remains.
- ts-e5a705, ts-a9b0ac (open): dev stack dies or serves stale plans after contract or migration edits.
- ts-ce6224, ts-8e4509, ts-df26c6, ts-e4b8b9 (open): `docs/deploy.md` and `Containerfile` describe a
  release flow and base image that no longer exist; page release is hand steps.
- ts-ec2582, ts-dbb759, ts-02f63e (open): Playwright rows and Valkey rate-limit state persist across runs.

Stale (done in the tree, status not updated; check each with `tasks show` before trusting):
ts-c90cde (`generated/queries.ts` deleted), ts-0753d2 (`src/server/httpapi/scope.ts` exists; names
`band.ts`, which is now `bands.ts`), ts-7e9145 (`session.ts:38-47` checks `last_active`; cleanup task
exists), ts-a43f6f (see row 6), ts-638e46 (`/db` runner landed in `152e50b`), ts-b401ca, ts-eebf4a (file
names renamed), ts-c48b32 (names `setlist-hub.ts`), ts-ae5e97 (its own log says the premise no longer holds).
