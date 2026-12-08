# postgres.garden: second pass

App root `../postgres.garden`, HEAD `bfa2c07` on `main` (read 2026-12-07). First pass was
at `13c598f` (2026-10-31). Paths are repo-relative. The app was rewritten a lot since then:
`server/` was renamed and split, the app now runs on stompbox v0.6.2 (`package.json:203`),
Solid was removed, the UI is Effect UI. `vscode-extension-samples/` and the workbench UI
(pev2, notebook renderer, monaco setup) were skipped as app-only.

Stale first-pass paths: `server/db.ts`, `server/apiSchema.ts`, `server/apiHandlers.ts`,
`server/envSchema.ts`, `server/ready.ts`, `server/services/{authService,sessionService,userService,
oauthService,playgroundService,webhookService}.ts`, `worker/transport.js`, `worker/tasks/*`.
None exist now.

## A. Changes since the first pass (rows 1-19)

1. Runtime and HTTP: Changed. Raw `Bun.serve` and the Vite-bridge in `server/index.ts` are gone.
   `ServerLive = HttpRouter.serve(...)` over `BunHttpServer.layer` with `maxRequestBodySize`
   64MB (`server/runtime.ts:79-91,126-129`); `server/index.ts` is 28 lines
   (`BunRuntime.runMain(Layer.launch(MainLive))`, `server/index.ts:28`). Pages are an
   Effect UI server render (`server/pages.ts`, 232 lines; `server/pageRender.ts`, 80 lines),
   not Vite middleware. COEP/COOP/CORP headers stay (`server/runtime.ts:59-70`).
   The contract moved to `shared/httpApi.ts` + `shared/api/*.ts` (one group per file, commit `18087aa`).
2. Versions: Changed. effect and `@effect/*` 4.2.0 (`package.json:204-212,241,276`), kysely ^0.29.9
   (`:246`), graphile-worker ^0.18.0 (`:243`), graphile-migrate 2.0.0-rc.6 (`:242`). `@effect/sql-pg`
   4.2.0 is now a dependency (`:212`; it backs stompbox's pools, unverified), `pg` ^8.23.1 stays (`:256`).
   `iovalkey` is gone; Valkey is Effect's `Redis` over `BunRedis.layerConfig` (`server/index.ts:11-24`).
3. Config and env: Changed. `server/envSchema.ts` and `assertEnv.ts` are gone. Env is read through
   Effect `Config` where used (`server/config.ts:1-24`, `server/runtime.ts:102-103`, `worker/worker.ts:67`).
   `.env.schema` still says it mirrors `server/envSchema.ts` (`.env.schema:1-5`), which no longer exists.
4. Pools and roles: Changed. App-owned `RootPool`/`AuthPool`, `withRequestTransaction` and the
   semaphore are gone. Pools, role contract and per-request visitor transaction come from stompbox
   `OwnerPool`/`ApiPool`/`Visitor` (`server/database.ts:1-3,44-63`, commit `9dcbc54`).
   `withAuthContext` calls `Visitor.run` with `RequestSession` (`server/visitor.ts:14-26`).
   The app wraps the layers in `untraced` so readiness queries make no spans (`server/database.ts:29-33`).
5. Typed handles: Changed. `requestDb = visitorDb<PublicDB>()` types the visitor handle to
   `app_public` tables only (`server/visitor.ts:9`, `server/database.ts:17`); owner services bind
   `runnerOn<DB, never>(Effect.succeed(pool))` in `make` (`server/services/sessions.ts:57-58`).
   This closes the gap the first pass noted (visitor handle could name `app_private`).
6. DB error mapping: Changed. `server/db.ts` `handleDbError` is replaced by one table,
   `DatabaseAnswers.make({codes, constraints})` (`server/databaseErrors.ts:26-57`), plus
   `FailureBoundaryLayer.make(FailureBoundary, toHttpError)` (`server/failureBoundary.ts:12`). Each code
   gets its own HTTP class (LOGIN 401, LOCKD 423, DNIED 403, NTFND 404 ...), no longer all 400
   (commit `d3ea6d9`). New code `STALE` (`server/databaseErrors.ts:44`).
7. Migrations and codegen: Changed. 10 committed migrations now (`migrations/committed/000001-000010`).
   New: `000006` storage quota default, `000007` `update_playground`, `000008` link_or_register_user fix,
   `000009` emailed tokens stored as hashes (`6c2a1fd`), `000010` playground commits are one chain.
   `.gmrc.js` replaces `.gmrc`. Codegen unchanged (`.kysely-codegenrc.json:1-7`).
8. Sessions: Unchanged in design. Still Valkey hash + `app_private.sessions` row
   (`server/services/sessions.ts:44-171`), absolute 30-day expiry (`:15-16`). Now uses `Secrets`
   (`server/secrets.ts`) and Effect `SecureRandom`. Cookie builders are one `Cookies` service
   (`server/services/cookies.ts:20-52`), but still two ways to write the cookie (`:12-14`).
   `SessionMiddleware` still turns any lookup failure into anonymous (`server/services/sessionMiddleware.ts:23-24`).
9. Password auth: Changed in one way. Emailed tokens (reset, verify, delete) are hashed at rest
   (`migrations/committed/000009.sql:18-47`, `6c2a1fd`); mail links carry parameters in the URL fragment (`6f93b99`).
   Flows are still app SQL functions in `app_private`, called by `server/services/auth.ts:46-80` and
   `server/services/users.ts`. Not moved to stompbox `./auth` (`CLAUDE.md:35-36`: "Security code and auth SQL will follow").
10. OAuth: Unchanged (GitHub, arctic, `server/services/oauth.ts:14,206`); popup page in
    `server/services/oauthPopup.ts` (216 lines). `000008` changed link_or_register_user.
11. Authorization: Unchanged in structure. `000006`/`000007` add quota default and `update_playground`
    (edit-link holder may change metadata, commit `75b5318`).
12. Rate limiting: **Now present** (was absent). `RateLimiter` from `effect/persistence/RateLimiter` with a
    Valkey store (`server/services/rateLimiter.ts:15-24`, key prefix `${VALKEY_KEY_PREFIX}rl:`),
    `RateLimitMiddleware` per endpoint (`shared/api/rateLimit.ts`), 11 rules by `group:endpoint`, keyed by `ip` or `user`,
    each with `whenStoreDown` allow/deny (`server/rateLimit.ts:32-53`). IP is `networkOf` (IPv6 to /64,
    `server/clientIp.ts:7-13`) from `request.remoteAddress` or `TRUSTED_PROXY_HEADER`
    (`server/rateLimit.ts:74-83`; cartridge sets `x-real-ip`, `cartridge.json:46`). Commit `dcd4ac1`.
13. Realtime: Unchanged, absent (`rg -i "listen|notify|EventSource|WebSocket"` in server/worker/shared finds only comments).
14. Worker and mail: Changed. Worker runs inside the server process (`worker/worker.ts:34-110`, commit `ebe7eaa`);
    the graphile-worker CLI only installs the schema (`package.json:38-39`). Tasks are Effect services
    (`worker/accountMail.ts`, `expiredPlaygrounds.ts`, `invitations.ts`, `sponsorship.ts`), run through stompbox
    `runWorker`/`effectTask` (`worker/worker.ts:3,86-110`). Mail is stompbox `EmailDelivery.layer`, `mailKind`,
    `Mailer.layerConfig` (`worker/email/mailKinds.ts:1-64`, `server/runtime.ts:20,57`). Templates are embedded
    in the bundle (`worker/email/templates.ts:1-19`, `e3d51d3`). `send_email` has a per-address cap (`11fcc7a`).
    The `organization_invitations__send_invite` task now exists via stompbox `invitationTask` (`worker/worker.ts:99-103`);
    no page accepts invitations yet (`worker/worker.ts:77`). Cron still one job (`worker/crontab:16`).
15. Tests: Changed. HTTP tests run `TestApi` on a loopback port (`server/test/apiHarness.ts:34-64`, commit `95c6a14`),
    no longer `toWebHandler`. Test DB is real now: `globalSetup` recreates `<name>_test` via `ops dev db reset` +
    `graphile-migrate watch --once` + worker schema (`server/test/globalSetup.ts:11-22`, `server/test/testDatabase.ts:7-17`).
    Vitest include is `server/**`, `worker/**`, `src/**` (`vitest.config.ts:20`). 53 `*.test.ts` files outside samples.
    Playwright now has `globalSetup` and 5 specs (`playwright.config.ts`, `e2e/*.spec.ts`, 1709 lines in `e2e/`).
    Merge `466d621` is titled "Adopt stompbox /visitor and /testing", but no file imports `@danielfgray/stompbox/testing`.
16. Telemetry: Changed. `server/tracing.ts` (32 lines) keeps OTLP + DevTools; DevTools now wraps the OTLP layer
    (`server/tracing.ts:25-31`). `server/metrics.ts` has 3 counters (`auth.attempts`, `auth.active_sessions`,
    `webhook.received`); `http.errors` is gone. The server no longer reads `x-ui-action`/`x-ui-feature`
    (`rg x-ui server` finds nothing), though the client still sends them (`src/requestTelemetry.ts:15-16`).
    The failure boundary logs unexpected failures once with the trace id (`server/failureBoundary.ts:20-33`).
17. API contract: Changed. `shared/httpApi.ts` + `shared/api/{auth,feedback,playgrounds,rateLimit,users,webhooks,failureBoundary}.ts`.
    Browser uses `HttpApiClient.make(PgGardenApi)` through `ApiCaller` (`src/httpapi-client.ts:19-50`). SSR uses an
    in-process client over the same routes (`server/inProcessApi.ts`, `server/loopback.ts`). New `/api/feedback` endpoint
    (`server/api/feedback.ts`, `shared/api/feedback.ts`).
18. Deployment: Changed. `cartridge.json` is `roamancer/v2` with one service, `postgres-garden-server`
    (`cartridge.json:1-30`); the separate worker service is gone (worker runs in the server). Valkey env now
    `VALKEY_KEY_PREFIX`, `TRUSTED_PROXY_HEADER` (`cartridge.json:45-46`). Health check is `/healthz`
    (`server/health.ts:28-63`) naming `database`, `valkey` or `worker`. Dockerfile on `oven/bun:1.4.5`, copies
    `.gmrc.js` (`Dockerfile:1-45`). CI no longer deploys (`.github/workflows/ci.yml`; commit `9e62bff`).
    `docker-compose.yml` and `nixpacks.toml` still present (not touched since `ebe7eaa`, `66c2076`).
19. App-only: Added feedback form and endpoint (`88b3159`), edit-link metadata update (`75b5318`), playground commit chain with
    stale-basis check (`3fa2420`), 1MB bound for saves with no account (`5d18ce4`), server-rendered Effect UI shell (`60ebac2`).

## B. New rows

20. Frontend stack: Effect UI (`effect/ui`, `effect/ui/html`: `Command.Service`, `Query.Service`, `UiSchema.TaggedEnum`
    in `src/features/auth-panel/webview/views/RegisterView.ts:1-25`) mounted inside a VS Code workbench
    (monaco-vscode-api, 39.0.5). No React, no router library; `src/features/router.ts` and `src/shared/routes.ts` own routes.
    Vite 8 (`package.json:296`), separate builds for webviews, renderer, client (`package.json:11-15`). Server renders the
    shell and the client hydrates (`60ebac2`, `server/pages.ts`). Solid removed (`bc001e5`). `docs/design/effect-ui.md` is the design.
21. Server state: `HttpApiClient.make(PgGardenApi)` wrapped in `ApiCaller.call(action, run)`, which adds `x-ui-action`/`x-ui-feature`
    headers and a span (`src/httpapi-client.ts:19-50`). Cache is Effect UI `Query.Service` with `staleTime`
    (`src/shell/pageState.ts:30-38`, `src/features/account/webview/queries.ts:23,56,79,94`). Webviews cannot use `fetch`, so a relay
    through the extension host carries requests (`src/features/webview/relay*.ts`, `relayTransport.ts`). SSR uses an in-process
    transport (`httpapi-client.ts` comment, `server/inProcessApi.ts`). No TanStack Query.
22. Forms and validation: Elm-style messages (`EditedUsername`, `Submitted`, `Failed`) per view, no form library
    (`RegisterView.ts:14-25`). The API's `InvalidOperation.issues` list is not read: `rg "issues" src` finds nothing in app code,
    so schema errors show as one message, not per field.
23. UI kit: hand-written Effect UI helpers and plain CSS, no tailwind, no component library. `chrome.ts` (100 lines: `Header`,
    `ErrorBanner`, `Field`, `LinkButton`, `SubmitButton`, `GitHubButton`, `Divider`) + `styles.css` (190 lines) for the auth panel
    only (`src/features/auth-panel/webview/chrome.ts:1-100`). Each feature has its own `styles.css` (7 files). No Modal/Toast/Layout.
24. Auth UI: login, register, forgot, reset, verify views in one auth panel webview (5 views, 761 lines under
    `src/features/auth-panel/webview/views/*View.ts`), account settings webview (profile, emails, security, linked accounts,
    danger zone: `src/features/account/webview/sections/`). Current user: `InitialPage` from the server-rendered page state
    (`src/shell/pageState.ts:18-24`) and `AuthProvider` in `src/features/auth.ts:68-100`, which also caches the username in
    `localStorage`. That is two sources (open task: cookie vs localStorage, `ts-541475`).
25. Error display: one helper, `errorMessage` from `@danielfgray/stompbox/http/client` (used in 17 files, e.g.
    `src/features/auth-panel/webview/views/LoginView.ts:1`, `src/features/webview/failureMessage.ts:3-11`). It adds the `traceId`
    for `InternalError`. One wrapper, `failureMessage`, for `AsyncResult` failures (`failureMessage.ts:8-11`). `ErrorBanner` shows it.
26. Tooling: scripts in `package.json:6-56`. `lint` = `oxlint --type-aware && ast-grep scan && ast-grep test` (`:22`); `typecheck` = tsc main + sw (`:30-32`);
    `prepare` patches tsc/oxlint via `effect-tsgo` and installs lefthook (`:55-57`). `lefthook.yml:1-14`: pre-push typecheck, lint,
    `ops signoff pre-push`. `scripts/verify` runs typecheck, lint, ast-grep (`scripts/verify:6-9`); `scripts/worktree-setup` runs
    `bun install --frozen-lockfile` and `ops dev db up`. `sgconfig.yml:1-12` lists `rules` (the template's 7 service-shape rules,
    same content, quote style differs only: `rules/service-name.yml:10` vs template) and `tools/ast-grep/rules` (5 own rules).
    Own oxlint plugin `tools/oxlint/qa-review` (10 rules, 1301 lines, `.oxlintrc.json:4-14`); no other app has a `tools/` directory
    (checked `ls ../<app>/tools`). tsconfig has the Effect language service with deterministicKeys as error (`tsconfig.json:44-49`).
    `.oxfmtrc.json` is 4 lines. No `patches/`. No mprocs. `tsconfig` paths `lib/*`, `generated/*`.
27. Tests: `@effect/vitest`, 53 test files; `TestApi` loopback harness (`server/test/apiHarness.ts`), `requestProbe`
    (`server/test/probeServer.ts`), in-memory rate limiter stores (`server/test/rateLimiterStores.ts`), log capture
    (`server/test/logRecords.ts`). DB tests hit real Postgres `_test` (`server/test/globalSetup.ts`, `testDatabase.ts`); no pgTAP.
    Playwright (`playwright.config.ts`): one worker, system Chromium path hard-coded to `/usr/bin/chromium` (`:41`), 60s timeout.
    E2E signs in through dev-only `/api/testing/*` routes (`createUser`, `clearTestUsers`, `clearRateLimits`, `mailTo`;
    `server/testing.ts:110-157,247-253`; `e2e/helpers.ts:35-50`). Stompbox `TestApp` and its checks C1-C8 are not used.
28. Dev environment: `bun run init` = `env:init db:setup worker:schema` (`package.json:52`). `predev` runs `scripts/dbEnsure.ts`
    (128 lines: retry-connect, then `ops dev db up` via npm-run-all, `:96-118`). `scripts/generateEnvFile.ts` (200 lines) prompts for
    names; URLs come from `ops dev db up` (`generateEnvFile.ts:46`). `.env.schema` (varlock-style, stale). Codegen is `kysely-codegen`
    run from `.gmrc.js` `afterCurrent` (first-pass row 7). No docker-compose for dev DB use; `docker-compose.yml` is a deploy leftover.
    `bun run dev` runs only the server (`package.json:8`).
29. Deploy: `cartridge.json` roamancer/v2, one service, `start:prod` = `bun run migrate && worker:schema:prod && start` (`package.json:19`).
    Dockerfile two-stage (`Dockerfile:1-45`). Worker in-process. Response headers set both in the app and in cartridge routes
    (`server/runtime.ts:59-70`, `cartridge.json:22-26`), and again in `docker-compose.yml:27-29`.
30. Agent docs: `CLAUDE.md` only, no `AGENTS.md`. Near-copies of template text: `### Tests` (`CLAUDE.md:22-24`) repeats the template
    `Testing` bullet ("`@effect/vitest`; a suite shares its services through `layer(..., { excludeTestServices: true })`. HTTP tests
    use `TestApi` ...") and `## Backend reference` (`CLAUDE.md:30-42`) says to copy the template's patterns. The template's
    service-shape rule list is not in `CLAUDE.md` (the rules are in `rules/`). `CLAUDE.md:35` says stompbox v0.4.0; package is v0.6.2 (drift).

## C. stompbox use

Version: `github:DanielFGray/effect-stompbox#v0.6.2` (`package.json:203`; installed `node_modules/@danielfgray/stompbox/package.json` = 0.6.2).
Subpaths imported (rg, non-test + test): `/http` (shared contract, server, client UI), `/http/server`
(`server/failureBoundary.ts:1`, `server/databaseErrors.ts:2`), `/http/client` (`errorMessage`, 17 files), `/db`
(`runnerOn`, `toDatabaseError`, `DatabaseError`), `/visitor` (`OwnerPool`, `ApiPool`, `Visitor`, `visitorDb`, `ownerDb`, `RequestSession`),
`/mail` (`Mailer`, `EmailDelivery`, `mailKind`, `invitationMail`, `invitationTask`, `MailCapture`, `mailProvider`),
`/worker` (`runWorker`, `effectTask`, `WorkerError`; `worker/worker.ts:3`), `/delivery` (`Features`; `server/database.ts:2`).
Not imported: `/auth`, `/auth/api`, `/auth/http`, `/checker`, `/testing`, `/liveview*`.

Wraps, workarounds and duplicates:

- `server/database.ts:29-33` `untraced`: wraps stompbox pool layers so connections open with tracing off (via `Layer.fromBuildMemo`). Stompbox does not offer this; every app with a traced health check needs it.
- `server/database.ts:44-63`: provides `Features = []` and `BunServices.layer` only to satisfy `Visitor.layer`'s requirements ("type requires FileSystem and Path", `:57-62`). An app that migrates with graphile-migrate declares no delivery features but must still wire these.
- `server/database.ts:20-24` `Queries` type and `server/rows.ts:1-51` row Schemas: local glue over `ownerDb`/`runnerOn`.
- `server/dependencies.ts:19-61` `waitFor`, `OwnerPoolReady`, `ApiPoolReady`: waits for the stompbox pools to answer; stompbox's `Visitor.layer` checks roles but the app adds its own readiness retry.
- `server/health.ts:14-20`: reads both stompbox pools for `/healthz` with `toDatabaseError`.
- `worker/accountMail.ts`, `worker/sponsorship.ts`, `worker/expiredPlaygrounds.ts`, `worker/invitations.ts`: each repeats `const db = runnerOn<DB, never>(Effect.succeed(pool))` after `yield* OwnerPool` (also `server/services/{auth,users,sessions,webhooks,oauth}.ts`, `server/testing.ts`). That is 11 copies of one two-line binding.
- Duplicates of stompbox `/auth` (not imported): `server/services/sessions.ts` (217 lines, Valkey + `app_private.sessions`), `server/secrets.ts` (61), `server/services/auth.ts` (173), and the auth SQL in migrations. Stompbox has `Sessions` that stores a SHA-256 secret hash with idle and absolute expiry (`../stompbox/src/auth/Sessions.ts:1-60`). The two differ: the app caches the session in Valkey and has absolute expiry only.
- `server/test/globalSetup.ts` + `testDatabase.ts` (88 lines) duplicate what stompbox `/testing` `TestApp.layer` documents for an app on graphile-migrate (`../stompbox/docs/testing/design.md`, "An app on graphile-migrate runs its committed migrations").
- Mail: `package.json:298-300` holds `fromEmail`, `projectName`, `legalText` for `EmailDelivery.layer({brand})` (`worker/email/mailKinds.ts:55-61`) and `Mailer.layerConfig({defaultFrom})` (`server/runtime.ts:57`). Also a deployment fact (the production sender address) in a tracked file.

## D. Candidates (ranked)

1. **Sessions + cookies + secrets** — `server/services/sessions.ts:1-217`, `server/services/cookies.ts:1-54`, `server/secrets.ts:1-61`,
   `server/services/sessionMiddleware.ts:1-29`, `shared/session.ts:1-44` (about 405 lines). Cookie `id.secret`, hashed secret, Valkey cache cross-checked
   against a DB row, constant-time compare. Varies: Valkey prefix, TTL, role set, cookie name. The template has the same piece in its own files
   (`../effect-web-template/server/services/session.ts`, `sessionCookie.ts`), so a security fix lands in several copies (e.g. `abb6e91`, `8dcbd15`,
   `3de6ece` were app-only fixes). Destination: stompbox `/auth` `Sessions` (add the Valkey cache as an opt-in layer) and delete local copies. Open tasks
   `ts-06a41e` (non-atomic HSET + EXPIRE) and `ts-69b56e` (middleware hides DB failure as anonymous, `sessionMiddleware.ts:23-24`) would then be fixed once.
2. **Dependency wait + health route** — `server/dependencies.ts:1-81`, `server/health.ts:1-76` (157 lines). `waitFor` retry (about 78 s), pool and Valkey ready layers,
   `/healthz` with `{status, commit, failed}`, 2 s timeout, only failures logged. Varies: dependency list, worker check. Template has near copies
   (`../effect-web-template/server/dependencies.ts` 58 lines, `health.ts` 73 lines; diff is large: `diff | wc -l` 101 and 141), so drift already exists.
   Destination: stompbox module (`/http/server` or a new `/health`) that takes a list of named checks; the Postgres pool checks can live next to `OwnerPool`/`ApiPool`.
3. **Rate limiting** — `server/rateLimit.ts:1-143`, `server/services/rateLimiter.ts:1-46`, `shared/api/rateLimit.ts:1-17`, `server/clientIp.ts:1-21`,
   `server/test/rateLimiterStores.ts:1-37` (about 264 lines). Rule table by `group:endpoint`, key by ip or user, store-down policy, `networkOf` IPv6 /64.
   Varies: only the `rules` table and the `CurrentSession` import. Template has `rateLimit.ts` 169 lines, `clientIp.ts` 33, `services/rateLimit.ts`.
   Destination: stompbox `/http/server` (middleware factory taking `rules` and a caller-key function).
4. **Auth and account SQL + services** — `migrations/committed/000001.sql` (login/lockout/reset/verify/change/delete functions), `000009.sql`,
   `server/services/auth.ts:1-173`, `server/services/users.ts:1-208`, `server/services/oauth.ts:1-362`, `server/services/oauthPopup.ts:1-216`. `CLAUDE.md:35-36`
   already says this will follow. Varies: schema name (`app_private` vs stompbox's `auth_private`), role enum, GitHub sponsor lookup (app-only).
   Destination: stompbox `/auth` (it exists: `src/auth/Passwords.ts`, `Sessions.ts`, `migrations/`); the app's `000009` token hashing and the first-pass reset fix `92f0135` show fixes that must reach every copy.
5. **Test database bootstrap + API harness** — `server/test/globalSetup.ts:1-49`, `testDatabase.ts:1-39`, `apiHarness.ts:1-68`, `probeServer.ts:1-65`, `logRecords.ts:1-33`
   (254 lines). Reset `_test` DB, run graphile-migrate once, serve routes on `127.0.0.1:0`, client with `redirect: "manual"`. Varies: the layer graph and the commands.
   Template has its own `apiHarness.ts` (135 lines) and `probeServer.ts` (88). Destination: stompbox `/testing` (`TestApp` already covers the reset + install step; add a "graphile-migrate" install helper).
6. **Shared tooling** — `rules/*.yml` (7) + `rule-tests/` (verbatim copies of the template's, quote style only differs), `tools/oxlint/qa-review` (1301 lines, 10 rules, app-only
   so far), `lefthook.yml` (14 lines), `scripts/verify` (10), `scripts/worktree-setup` (11). Destination: template, with a convention that apps vendor or reference the rules by path;
   the oxlint plugin is a stompbox or template candidate if another app wants it (guess).
7. **In-process client and loopback** — `server/loopback.ts:1-25`, `server/inProcessApi.ts:1-70`. App's comment for `InProcessOrigin` lacks the template's note about
   `Secure` cookies and https (template `loopback.ts`, diff shows the extra comment). Destination: stompbox `/http/server`.
8. **Tracing layer + request-span headers** — `server/tracing.ts:1-32`, `server/metrics.ts:1-32`. The template adds `RequestSpanHeaders` (records `x-ui-action`, `x-ui-feature`;
   `../effect-web-template/server/tracing.ts:54`); the app lacks it though its client sends them. Destination: stompbox, or template convention.
9. **Valkey SCAN helper** — `server/valkeyKeys.ts:1-23` (`scanKeys`, KEYS is refused by the production ACL). Used by `server/testing.ts` to clear test keys. Not in the template. Destination: stompbox
   (small, 23 lines; fix `6cce78f` was a bug found here).
10. **Pool binding glue** — the 11 `runnerOn<DB, never>(Effect.succeed(pool))` lines (section C) and `untraced` (`server/database.ts:29-33`). Destination: stompbox `/visitor` export of `ownerRunner<DB>()` and an `untraced` option on the pools.
11. **Failure boundary + report** — `server/failureBoundary.ts:12-33` (`reportUnexpected`: logs once with trace id, builds `InternalError`). Used by the OAuth popup routes. Template `failureBoundary.ts` is 71 lines. Destination: stompbox `/http/server`.
12. **Dev scripts** — `scripts/dbEnsure.ts:1-128` (retry-connect then `ops dev db up`), `scripts/generateEnvFile.ts:1-200`, `scripts/dbSetup.ts:1-32` (a wrapper that calls `ops dev db reset`). The template has `scripts/dbEnsure.mjs`, `generateEnvFile.mjs`, `copyToApp.mjs`. Destination: template; convention that apps call `ops dev db up` directly (guess: `dbSetup.ts` can be deleted).

## E. Pain points

TODO/FIXME/HACK in app code (excluding pev2, webview-dist, `src/example-big-schema.ts`): none about sharing. `src/features/introspection.ts:118,280` TODOs are app-only.
Open tasks (`tasks list -p postgres.garden`, not done/canceled; many are stale from the Elysia and Effect v3 era and should be closed, unverified which):

- `ts-06a41e` Layer Valkey and make session persistence failure-safe: HSET then EXPIRE then DB insert are not atomic (still true: `sessions.ts:109-124`; Valkey is a service now, so half is done).
- `ts-69b56e` SessionMiddleware hides DB failures as anonymous: still true (`sessionMiddleware.ts:23-24`).
- `ts-b3f96f` Share one authenticator transaction per request: now provided by stompbox `Visitor.run`; likely done (unverified).
- `ts-27b367` Merge `src/shared/schemas.ts` with `server/models.ts`: `server/models.ts` is gone; wire shapes are in `shared/schemas.ts` (64 lines); likely done (unverified).
- `ts-541475` Auth state has two sources of truth (cookie vs localStorage username): still true (`src/features/auth.ts:96-100`).
- `ts-1b04c4` Split the postgres feature closure into services; `fromPromise`, `PromiseError`, `acquireDisposable`, `runCommand` duplicated in `postgres.ts` and `workspaceSwitcher.ts`: app-only duplication (VS Code helpers).
- `ts-5add71` Export metrics (`OTEL_METRICS_EXPORTER=otlp` missing in cartridge): `cartridge.json:36-37` sets traces and logs only.
- `ts-f3d1cc` Set `service.version` to the image git sha: `server/tracing.ts:16-18` uses `packageJson.version` (`0.0.0`).
- `ts-1d7dcf` Keep statement text on the `db.query` span: the span is now made inside stompbox.
- `ts-6df196` PGlite test reset: app-only.
- `ts-a75d49`, `ts-e3f064` refer to files that no longer exist (`server/ready.ts`, `server/layers/*`).
- `ts-8e2123` Organizations API: SQL exists, no server code (`rg organization server` finds only the invitation task wiring `worker/worker.ts:74-80`).
  Drift I found without a task: `CLAUDE.md:35` v0.4.0 vs v0.6.2; `.env.schema:1-5` names a deleted file; `Dockerfile:34` comment mentions Dokploy; `docker-compose.yml:27-31` repeats the cartridge headers and has rate-limit labels; `playwright.config.ts:41,50` hard-codes `/usr/bin/chromium`; merge `466d621` says `/testing` adopted, no import exists.
