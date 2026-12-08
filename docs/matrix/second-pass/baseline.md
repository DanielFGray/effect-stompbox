# Baseline: what stompbox and the template offer (read 2026-12-07)

Paths are relative to ../stompbox (S:) or ../effect-web-template (T:).
Line counts are `cat | wc -l` of git-tracked files under the subpath's src dir, SQL excluded.

## 1. stompbox

Version: package.json says 0.6.2. Tag v0.6.2 exists (commit c4f1dbd "release: v0.6.2", 2026-12-05). Tags
v0.3.0 .. v0.6.2 are local; the newest five are v0.3.0, v0.4.0, v0.6.0, v0.6.1, v0.6.2 (`git tag`).
HEAD (079d156) is 17 commits past the tag, all liveview work (`git log v0.6.2..HEAD`). The tag tree
already holds src/liveview and dist/liveview (`git ls-tree v0.6.2`, 26 files); task ts-1a5da4
"Release a stompbox version that contains /liveview" is still open, so it may be stale or about the
newer commits (unverified which).
Four apps pin v0.6.2 (section 3). README.md:15 says "four apps depend on stompbox now" (matches).

The module's shared rules: each subpath is opt-in, deps are optional peers (S:README.md:63-70).
Peers: effect ^4.2.0, @effect/sql-pg ^4.2.0, @effect/platform-bun, kysely, graphile-worker,
nodemailer, mjml, html-to-text, lodash.template (S:package.json peerDependencies).
Note the template pins effect 4.1.3 (T:package.json), below stompbox's ^4.2.0 peer; task ts-7ea9c7
plans 4.1.4 and ts-47bff0 plans 4.2.0 for the template.
No subpath reads env except where marked below; none of the exports needs a Dockerfile.

### Subpaths (package.json "exports", 16 entries)

| Subpath                                      | Lines | Tests (files)                                                  | Design doc                                |
| -------------------------------------------- | ----- | -------------------------------------------------------------- | ----------------------------------------- |
| /db                                          | 200   | 0 own (covered via test/http/DatabaseAnswers)                  | docs/visitor/design.md                    |
| /visitor                                     | 309   | 1 (test/visitor/Visitor.test.ts)                               | docs/visitor/design.md                    |
| /checker                                     | 731   | 0 in test/checker (none exists); exercised via TestApp/Visitor | docs/checker/design.md                    |
| /testing                                     | 235   | 1                                                              | docs/testing/design.md                    |
| /auth, /auth/api, /auth/http                 | 499   | 3                                                              | docs/auth/design.md                       |
| /delivery                                    | 573   | 10                                                             | docs/delivery/design.md                   |
| /http, /http/server, /http/client            | 376   | 3                                                              | docs/http/design.md                       |
| /mail                                        | 707   | 2                                                              | docs/mail/design.md                       |
| /worker                                      | 189   | 1                                                              | none (task ts-0e166e asks for more tests) |
| /liveview, /liveview/client, /liveview/mount | 3129  | 11                                                             | docs/liveview/*.md (5 files)              |

**/db** (S:src/db/index.ts:1-4). Query runner on Effect SqlClient plus Postgres error typing.
Names: `db`, `runnerOn`, `QueryReturnedNoRow`, `DatabaseError`, `isDatabaseError`, `PostgresReport`,
`toDatabaseError`, `onSqlState`. Asks of the app: nothing at startup; queries are Kysely compiled
and run through SqlClient (ADR 0006). Maturity: used by apps; task ts-9d7c5a (onSqlState should map constraint names),
ts-30e57b (document composite columns and JSON parameters).

**/visitor** (S:src/visitor/index.ts:1-14). Runs each request in one transaction as the visitor role with the session bound for RLS.
Names: `Visitor`, `visitorDb`, `ownerDb`, `ApiPool`, `OwnerPool`, `VisitorTransaction`, `RequestSession`,
`RequestSettings`, `StartupCheckFailed`, `NestedVisitorRun`, `InvalidRequestSetting`.
Asks: env `AUTH_DATABASE_URL` (+ optional `AUTH_DATABASE_POOL_SIZE`) and the owner pool's equivalent
(S:src/visitor/Pools.ts:20-21, 33-37); `DATABASE_VISITOR` and an owner role derived from the pool
(S:src/checker/Roles.ts:41-52); SQL `current_session_id`/`current_user_id` (the `auth` feature, ADR 0004).
Startup: building `Visitor.layer` runs checks C1, C2, session-login, and fails `StartupCheckFailed`
if any feature in `Features` is behind its latest migration (S:src/visitor/Visitor.ts:92-98, 160-171, 186-200).
Maturity: ADR 0002 (proposed), ADR 0004, 0006 (accepted); design says "implemented" (S:docs/visitor/design.md:3).
Open: ts-45795f (pools cannot be built untraced), ts-20d620 (per-role table types).

**/checker** (S:src/checker/index.ts:1-5). Security checks C1-C8 as Effects against a live Postgres; has a CLI (src/checker/cli.ts).
Names: `Finding`, `Level`, `c1`..`c8`, `visitorReach`, `RoleContract`, `roleContract`, `sessionLogin`, `RoleMissing`.
Asks: `DATABASE_VISITOR` (+ owner/auth URLs) and a database with an owner and a visitor role (ADR 0002). Catalog checks read-only;
behaviour probes write and need a disposable database (S:docs/checker/design.md:15-21).
Maturity: 731 lines, no test directory of its own. S:docs/checker/design.md:4 still says "No code exists yet" (stale).
Open: ts-ebcdc4 (ship the checks as pgTAP helpers; says removing /checker and /testing is undecided).

**/testing** (S:src/testing/index.ts:1). In-process app test harness.
Names: `TestApp` (`TestApp.layer(app, {install, surface})`, `TestApp.client` with a cookie jar), `NotATestDatabase`, `TestDatabaseUnsafe`.
Asks: a disposable test database whose name passes its guard (S:src/testing/TestApp.ts:187 message), an install step and the visitor surface list;
it runs C1-C8 before tests (S:src/testing/TestApp.ts:74). ts-ebcdc4 says "no app imports /testing". ts-1a8445: a lint failure at TestApp.ts:90.

**/auth, /auth/api, /auth/http** (S:src/auth/index.ts:1-10). Postgres session and password auth as versioned SQL plus Effect services.
Names: `auth`, `passwords` (Feature objects), `Sessions`, `Passwords`, `CreatedSession`, `SessionLifetimesInvalid`; /auth/api: `CurrentSession`,
`SignedIn` (HttpApiMiddleware), `InvalidCredentials`, `AccountLocked`; /auth/http: `SignedInLive`, `SessionCookie`.
Asks: run `deliver([auth, passwords])` as owner (SQL in src/auth/migrations, src/auth/passwords); `passwords` needs the pgsodium
extension created by the host (S:src/auth/Feature.ts:15-18); schemas `auth`, `auth_private`, `stompbox` are package-owned (ADR 0007).
Maturity: design "accepted after council review ... sessions increment is built" (S:docs/auth/design.md:3-4). Only sessions and passwords exist;
verification, reset, OAuth are open tasks (ts-a079a9, ts-2e3b16).

**/delivery** (S:src/delivery/index.ts:1-4). Installs and upgrades feature SQL (and the app's own migrations) in one owner transaction, hashed, refusing edits to run migrations.
Names: `deliver`, `versionsBehind`, `Feature`, `Features`, `DeliveryRefused`, `prepareSql`, `SqlRefused`, `Delivered`.
Asks: owner pool (`OwnerPool`); the app lists its features. Maturity: ADR 0007 accepted; 10 test files; docs/delivery/design.md.

**/http** (S:src/http/index.ts:13-94). Shared error classes and the one error shape every body uses.
Names: `InputIssue`, `InternalError`, `InvalidOperation`, `Unauthorized`, `Forbidden`, `NotFound`, `Conflict`, `ServiceUnavailable`, `boundaryErrors`.
**/http/server** (S:src/http/server/index.ts:38,160). `DatabaseAnswers.make` (answer table: custom SQLSTATE, constraint -> class) and `FailureBoundaryLayer.make` (logs the defect with trace id, answers 500 InternalError).
**/http/client** (S:src/http/client/index.ts:13). `errorMessage(error)`: one message string per API error (the only browser-side helper besides liveview).
Asks: the app passes its custom SQLSTATE codes and constraint names; no env. Maturity: design "implemented" (S:docs/http/design.md:3); 3 tests.
Open: ts-3fabc5 (export `reportUnexpected`; postgres.garden copies it).
Design caveat: adopting changes the `_tag` and body of setlist's answers (S:docs/http/design.md:3-10); the template and postgres.garden must move to /db first.

**/mail** (S:src/mail/index.ts:1-30). Mailer adapters, template rendering and `send_email` job helpers.
Names: `Mailer`, `MailCapture`, `MailProvider`, `mailProvider`, `SmtpSettings`, `MailMessage`, `EmailDelivery`, `mailKind`, `queuedEmail`, `MailJob`,
`MailTemplateError`, `invitationTask`, `invitationMail`, `InvitationPayload`.
Asks: env `NODE_ENV`, `MAIL_PROVIDER`, `EMAIL_FROM`, `ETHEREAL_ACCOUNT_FILE`, `CLOUDFLARE_EMAIL_API_TOKEN` (S:src/mail/Mailer.ts:57-61, 138-139, 213, 248);
the app owns the MJML templates and registers `send_email` in its task list. Design says it replaces the copies in the template, postgres.garden, setlist
and dfg.rocks (S:docs/mail/design.md:3-6). Open: ts-160988 (Ethereal file path), ts-2e3b16 (emails SQL feature).

**/worker** (S:src/worker/index.ts:1-2). graphile-worker runner as a scoped Effect.
Names: `runWorker`, `RunnerOptions`, `effectTask`, `promiseTask`, `JobInfo`, `WorkerError`.
Asks: connection string, task list, crontab file in `RunnerOptions` (S:src/worker/Runner.ts:6-46); logs never carry payload (Runner.ts:24 comment).
Maturity: 1 test; ts-0e166e, ts-1afe84 open.

**/liveview, /liveview/client, /liveview/mount** (S:src/liveview/index.ts:1-10; S:src/liveview/client/index.ts:15 `start`; S:src/liveview/mount.ts:5 `LiveMount`).
Effect UI rendered on the server and patched into the browser over WebSocket; Bun only (S:README.md:23-24).
Names: `Gateway`, `makeSession`, `LiveComponent`, `WireMessage`, `Frame`, `Op`, `ClientBundleFailed`, `start`, `LiveMount`.
Asks: Bun server, a browser bundle built from /liveview/client. Maturity: 3129 lines, 11 tests, 5 docs; ts-e33880 says the applier's mount glue has never run in a DOM;
ts-9ebd54 and ts-ef4e0a propose style-guide work. API may change between minors (S:docs/adr/0010:... "API can change between minor versions").

### ADR status (S:docs/adr/*.md, front matter line 2-3)

In force (accepted): 0001 Postgres-only auth; 0004 session bridge; 0006 SqlClient; 0007 versioned SQL; 0009 one package on GitHub; 0010 grab-bag.
Partly in force: 0005 (superseded in part by 0008 and 0009); 0008 (supersedes 0005's template half; its three-app rule is superseded by 0010; the "app passes its data in; wiring stays in the app" part stands per 0010).
Proposed only: 0002 (host role contract) and 0003 (opt-in layers). The README cites both as rules (README.md:67-71, 3rd and 5th bullets; the Plan cites 0002) though they are not accepted.

Conflicts with README or each other:

- README.md "Plan" step 4 (the template and reference app, S:README.md:49-56 region) reads as if the template is a stompbox product. ADR 0008 line 3 says it supersedes "the template half of 0005" and moves code into packages, and the stompbox template task ts-88f15f is still "draft". The template now lives in a separate repo.
- README.md:5-7 and ADR 0010 say grab-bag, but README's "What is in it" still frames the Postgres modules as a survey result (README.md:21-22) and open tasks ts-746776/ts-c17e45 ask whether GLOSSARY, the epic title and the council rule match the grab-bag (unresolved).
- ADR 0009:9 shows `#v0.2.0` and lists subpaths without /mail, /delivery, /liveview, /auth/api, /auth/http (ADR 0009:13-14). The package.json exports have 16. ADR is out of date; README is right.
- docs/checker/design.md:4 "No code exists yet" vs src/checker (731 lines).
- ADR 0010 allows modules without three apps; docs/http/design.md:3 still says "Shared under ADR 0008".

## 2. effect-web-template (branch feat/start-frontend)

Rows 20-30 for the template (paths relative to T:).

20. Frontend: TanStack Start + TanStack Router (file routes), React 19, Vite 8, SSR (T:package.json deps; T:vite.config.ts:6-9; T:app/router.tsx:5). 1403 lines in app/ incl. 220 generated routeTree. Dev: `bun run dev:start` (port 3001, T:vite.config.ts:5). Task ts-06f0b8 asks whether to add @effect/atom-react.
21. Server state: no HttpApiClient in the browser, no TanStack Query. Each API call is a `createServerFn` that yields `ApiClient` and runs through `runServerFn` (T:app/api/users.ts:1-78; T:server/serverRuntime.ts, 182 lines; docs T:docs/design/in-process-callers.md). The result crosses the wire as an Effect `Result` via a serialization adapter (T:app/serialization.ts:1-23; T:app/start.ts:3-7). Invalidation: `router.invalidate()` after a mutation (T:app/routes/login.tsx:25-28). The current user comes from the root `beforeLoad` calling `me()` (T:app/routes/__root.tsx:17).
22. Forms: own 104-line `useForm` (T:app/forms.ts:1-104): decodes FormData with the same shared payload schema as the server (T:shared/payloads.ts, 159 lines), then runs the action. A `FormState` holds fieldErrors and formErrors; API `InvalidOperation.issues` (path, message) map to fields, dropping a leading `payload|params|query` segment (T:app/forms.ts:63-77). No form library.
23. UI kit: none. Plain HTML + one 118-line `styles.css` (T:app/styles.css); no tailwind, no react-aria. Shared components: `Form`, `Form.Row`, `Form.Errors`, `Field` in 121 lines (T:app/components.tsx). Test ids use `data-cy` (T:playwright.config.ts:19). No Button, Modal, Toast, Layout.
24. Auth UI: routes login, register, forgot, reset, verify, logout, settings (T:app/routes/*.tsx; settings is 261 lines). `redirectTo` handling in T:app/redirect.ts:1-16 (open-redirect guard); mailed tokens are read from the URL fragment (T:app/token.ts:1-6). Current user via root context (row 21).
25. Error display: one place, `fromError` (T:app/forms.ts:63-90): field messages for `InvalidOperation` with issues; every other error becomes one form message; an `InternalError` adds `(trace <id>)`. AGENTS.md says each app writes this helper once (T:AGENTS.md rule 2.5, "The template has no client code"; that line is now stale since app/ exists). Compare stompbox /http/client `errorMessage`.
26. Tooling: scripts in T:package.json:2-39 (bun, graphile-migrate `gm`, kysely-codegen `db:types`, mprocs `dev`). tsconfig with @effect/language-service plugin, `deterministicKeys` error, unstable-API allowlist (T:tsconfig.json:30-50). oxlint type-aware with @effect/tsgo presets (T:.oxlintrc.json:1-30). Formatter oxfmt. Lefthook pre-push runs typecheck and lint (T:lefthook.yml). ast-grep: `sgconfig.yml` ruleDirs `rules` (in repo), 7 service-shape rules + tests in rule-tests (T:sgconfig.yml:1-4). No patches/ dir. `scripts/copyToApp.mjs` copies listed template folders into an app's repo from its package.json `templateCopies` (T:scripts/copyToApp.mjs:2-12). Tasks ts-542e22 (document templateCopies), ts-3d5d34 and ts-d5fcd5 (shared ast-grep rule pack) are open.
27. Tests: vitest with `@effect/vitest`; 23 test files colocated in server/, worker/, shared/, app/ (T:server/*.test.ts). Harness: `TestApp` in T:server/test/apiHarness.ts (serves real HttpApiLive on a free port), `probeServer.ts`, `testDatabase.ts`, `globalSetup.ts`, `rateLimitStores.ts`. DB tests are TypeScript against `effect_test_dev_test`; no pgTAP (rg found none). e2e: Playwright, 3 files 266 lines, workers 1, two webServers (API on 3918, app on 3917) (T:playwright.config.ts:15-34). e2e signs in through the form UI (T:e2e/support.ts:26-29), makes users through `/api/testing/createUser` and reads mail via `/api/testing/mailTo` with the `capture` mailer; each test sends a random `x-real-ip` to avoid rate limits (T:e2e/support.ts:48-49).
28. Dev env: `bun run setup` = install, `env:init` (scripts/generateEnvFile.mjs writes .env), `db:ensure` (`ops dev db up`), `db:types` (kysely-codegen to generated/) (T:package.json:20-21). `bun run dev` runs mprocs with server, db watch, typecheck, vitest (T:package.json:36). No docker-compose (task ts-a272ba mentions one that a stale copy recreated). Migrations: graphile-migrate, 13 files in `migrations/current`. No pg-sourcerer. Open: ts-2d9835 (generateEnvFile never writes VALKEY_URL), ts-c31819 (scripts import undeclared dotenv).
29. Deploy: `cartridge.json` (`apiVersion roamancer/v2`): postgres with extensions incl. pgsodium, valkey, one service `bun server/main.bun.ts`, healthcheck `/healthz`, env DATABASE_OWNER/DATABASE_VISITOR/VALKEY_KEY_PREFIX, secrets for migration and api logins and the email token (T:cartridge.json:1-95). No Dockerfile in this branch; ts-63cc31 says the service has no `image`, which the platform requires. Migrate step: not in cartridge (unverified where it runs).
30. Agent docs: T:AGENTS.md "Effect Web Template - Agent Guidelines" with "Feature conventions", "Errors", "Postgres errors", "Tracing and logs"; ends with "Learning more about Effect: Before writing any Effect code, first read `node_modules/effect/AGENTS.md`", the same paragraph as S:AGENTS.md ("# Learning more about Effect") (verbatim copy). Task ts-2fb0d0 plans to move generic Effect guidance out into the effect-ts skill. T:docs/standardize/*.md (5 files) hold the cross-app conventions.

### stompbox imports in the template

None. `rg -i stompbox` over the template (excluding node_modules, bun.lock, generated) found no match. The template does not list it in package.json.

### Server parts of the template that duplicate a stompbox subpath

| Template file (lines)                                                                          | Duplicates                                          | Note                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T:server/db.ts (244), T:server/requestDatabase.ts (85)                                         | /db, /visitor                                       | Kysely on `pg` Promise driver wrapped in `DbHandle`, not SqlClient. S:docs/visitor/design.md:11 names these two files as the copy. S:docs/http/design.md:3-10 says the template must adopt /db first. |
| T:server/dbErrors.ts (151), T:shared/errors.ts (176)                                           | /http/server `DatabaseAnswers`, /http error classes | Same table of codes. Template adds `Locked`.                                                                                                                                                          |
| T:server/failureBoundary.ts (71)                                                               | /http/server `FailureBoundaryLayer`                 | Same job: log defect with trace id, 500.                                                                                                                                                              |
| T:worker/email/mailer.ts (257), T:worker/email/emailDelivery.ts (169), T:worker/templates/     | /mail                                               | S:docs/mail/design.md:3-6 lists the template's `mailer.ts` and `emailDelivery.ts` as the copies.                                                                                                      |
| T:worker/worker.ts (209)                                                                       | /worker                                             | Runner with job span; ts-8e0c7b, ts-861902 are template bugs on it.                                                                                                                                   |
| T:migrations/current/0110-sessions.sql, 0120-users.sql                                         | /auth (+ /delivery)                                 | `current_user_id()` there does not check expiry (S:docs/auth/design.md:17-19).                                                                                                                        |
| T:server/services/session.ts (128), auth.ts (175), shared/sessionCookie.ts                     | /auth, /auth/http                                   |                                                                                                                                                                                                       |
| T:server/test/apiHarness.ts, testDatabase.ts                                                   | /testing                                            | Different shape (HTTP harness vs `TestApp`).                                                                                                                                                          |
| T:server/health.ts (73), rateLimit.ts (169), realtime.ts (244 in services), tracing.ts, oauth* | none                                                | Unique to the template; stompbox has no module for them.                                                                                                                                              |

Epic ep-9fc14e (template) is about moving five apps onto "the template's backend patterns", not onto stompbox. Tasks ts-da32f5 (stompbox) names the opposite direction: apps delete wrappers and adopt stompbox. The two plans point at different sources of truth (conflict).

## 3. Other shared sources (rg of ../*/package.json, depth 1; node_modules skipped)

| Dependency                                                      | Apps using it (spec)                                                                                                                                            |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| @danielfgray/stompbox github:DanielFGray/effect-stompbox#v0.6.2 | setlist, dfg.rocks, dfg.codes, postgres.garden (each `package.json`); also dfg.codes-develop (a second checkout of dfg.codes)                                   |
| stompbox #v0.2.0 (old)                                          | dfg.rocks-click, dfg.rocks-proto (side checkouts of dfg.rocks)                                                                                                  |
| gigbag.js github:DanielFGray/gigbag#v0.4.4/0.4.5                | setlist (0.4.4), dfg.rocks (0.4.5), dfg.rocks-proto (0.4.5); dfg.rocks-click uses alphatab-kit#v0.4.3 under the same name. Domain package (music), not backend. |
| pgtap.ts github:DanielFGray/pgtap.ts#aa4c882                    | knowledgebase only. ts-ebcdc4 plans shared pgTAP helpers for every app.                                                                                         |
| @danielfgray/tw-heropatterns ^0.1.x (npm)                       | tailwind-test, doot, spacecity (not among the five apps)                                                                                                        |
| fibrae workspace:*                                              | fibrae repo (own monorepo)                                                                                                                                      |
| knowledgebase                                                   | no dependency on stompbox in its package.json; it is also the reference example in S:examples/knowledgebase                                                     |
| `templateCopies: ["rules","rule-tests"]` in package.json        | dfg.rocks, dfg.rocks-click, dfg.rocks-proto, postgres.garden, setlist (all except dfg.codes and knowledgebase). Mechanism: T:scripts/copyToApp.mjs.             |

No `file:`, `link:` or `git+ssh` dependencies found among the apps (jq filter on the prefixes returned only the rows above).

ast-grep rule dirs: no sgconfig.yml points outside its repo. Every `ruleDirs` is a local path (`rules`), found in dfg.rocks, dfg.rocks-click, dfg.rocks-proto, effect-web-template, setlist, postgres.garden (+ `tools/ast-grep/rules`, local). Sharing is by copy: `templateCopies` plus `copyToApp.mjs` (a check mode lists drift, T:scripts/copyToApp.mjs:3-12). dfg.codes, dfg.codes-develop and knowledgebase have no sgconfig.yml at depth 2 (`fd sgconfig.yml`). Template's own AGENTS.md says an app can instead list the template checkout's `rules/` in ruleDirs (T:AGENTS.md:57 end). Tasks ts-3d5d34 and ts-5c88b4 touch the same rules.

## 4. Open tasks that plan a shared piece

Project stompbox (status not done/canceled; `tasks list -p stompbox --json`):

- ts-da32f5: each app adopts stompbox and deletes its own Kysely wrapper and failure-boundary copies (note says v0.1.0/0.1.1, stale).
- ts-3fabc5: export `reportUnexpected` from /http/server (postgres.garden keeps a copy).
- ts-9d7c5a: `onSqlState` maps constraint names like `DatabaseAnswers`.
- ts-ebcdc4: ship checker rules as pgTAP SQL helpers that apps load from their own tests.
- ts-2e3b16: `emails` SQL feature (verification, reset, delete account, hashed tokens, `#token=` links).
- ts-a268ad: auth password sign-in feature and HTTP cookie adapter.
- ts-a079a9 (draft): auth email verification and OAuth features.
- ts-00d209: OIDC client module for the login broker.
- ts-235284 (draft): promise entry points so non-Effect apps can call stompbox.
- ts-573ec1 (draft): wire and cursor codec module.
- ts-7ae8ea: hash invitation codes at rest.
- ts-e49a34 (draft): template schedules `Sessions.deleteExpired` in the worker.
- ts-88f15f (draft): "Template and reference app".
- ts-2a9503: port knowledgebase onto the framework.
- ts-20d620: pg-sourcerer per-role table types.
- ts-45795f: untraced pool option; ts-160988: Mailer Ethereal path option.
- ep-619766: shared full-text search `/search` module for doot, dfg.codes, knowledgebase, template; children ts-bb78f9, ts-839df2, ts-35b37c.
- ts-be685b: auth tests share one install-and-services layer.
- ts-f884fc: lint with the effect-ts ast-grep rule pack.
- ts-1a5da4: release a version containing /liveview. ts-9ebd54, ts-ef4e0a, ts-e33880: liveview style and DOM test.
- ts-c17e45 / ts-746776: does the council rule and the GLOSSARY match the grab-bag framing.
- ts-1f2d3c: handoff, "fit stompbox to its stated goal and cut what apps find invasive" (unread beyond title).

Project effect-web-template:

- ep-9fc14e (in progress): move dfg.rocks, postgres.garden, setlist, dfg.codes and knowledgebase onto the template's backend patterns.
- ts-d5fcd5 (proposed): shared ast-grep rules for Effect patterns agents keep breaking; ts-3d5d34: move the rule pack copy under `rules/effect-ts`, installed from the effect-ts skill; ts-fcd565: rename `@perRequest` to `@provided`.
- ts-542e22 (proposed): document `templateCopies` in AGENTS.md.
- ts-29729b: template posts search on stompbox /search.
- ts-ded2f3: pattern for a form server function that returns a decode failure to the form before hydration.
- ts-03a0e3 (proposed): rate-limit patterns from postgres.garden.
- ts-f4442e: port staff-created accounts with an emailed invite login from dfg.rocks; ts-5eb2f0: signed forge webhook receiver from dfg.codes; ts-043191 (draft): inbound webhook pattern.
- ts-66f309, ts-95a01f, ts-9ce4ec, ts-8b650a: patterns for serving a frontend in-process (Effect UI, React Router, Vite SSR, process shell).
- ts-06f0b8: browser state in @effect/atom-react.
- ts-7e02dc, ts-88c185: tsgo globalJson and exactOptionalPropertyTypes as in postgres.garden.
- ts-47bff0 / ts-7ea9c7: build pools untraced / bump effect (pairs with stompbox ts-45795f).
- ts-2fb0d0: move generic Effect guidance out of project instruction files.
- ts-77e7a3: test runs check prerequisites first and stop with a named error.
- ts-a272ba: bug, a stale copy overwrote the template's package.json (a copy-based flow hazard).
