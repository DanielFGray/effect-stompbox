# Scope: what each subpath does and asks of an app

The goal of stompbox is a grab-bag of Effect modules that apps import one at a
time, so that a fix reaches every app through an upgrade (ADR 0010). An app is
asked for as little as possible: importing one module requires no checker, test
setup, startup check or special files, the source is readable through
go-to-definition, and a module can be copied out (ADR 0011).

Measured at version 0.7.1. "Used by" counts imports on each app's working
branch: dfg.codes (0.6.2), setlist (0.7.0), postgres.garden (0.7.1), dfg.rocks
(0.6.3) and effect-web-template (0.7.1).

## /db

- Does: typed query builder over `SqlClient`, `DatabaseError`, `onSqlState`.
- Used by: all five apps.
- Asks: the peer `kysely`, and a `SqlClient`.
- Verdict: keep (operator, 2026-12-25, ts-f4154a).

## /http

- Does: error classes shared by server and browser.
- Used by: all five apps.
- Asks: nothing beyond `effect`.
- Verdict: keep (operator, 2026-12-25, ts-f4154a).

## /http/server

- Does: failure boundary and database error answers for `HttpApi`.
- Used by: all five apps.
- Asks: nothing beyond `effect`; the app mounts the middleware.
- Verdict: keep (operator, 2026-12-25, ts-f4154a).

## /http/client

- Does: readable messages for API errors in the browser.
- Used by: setlist, postgres.garden, dfg.rocks, effect-web-template.
- Asks: nothing beyond `effect`.
- Verdict: keep (operator, 2026-12-25, ts-f4154a).

## /visitor

- Does: the API and owner pools; `Visitor.run` runs a request in one
  transaction as the visitor role, under row-level security.
- Used by: all five apps.
- Asks:
  - Env: `AUTH_DATABASE_URL`, `DATABASE_URL` (only with `OwnerPool`),
    `DATABASE_VISITOR`; optional `*_POOL_SIZE`.
  - Roles: an owner, a visitor, and an API login that can only switch to the
    visitor (ADR 0002).
  - Startup: `Visitor.layer` runs checker rules C1 and C2 and a session login
    check, and refuses to start on an error.
  - Only for an app that installs features: `Visitor.layerWithVersionCheck`
    also requires a `Features` list and a file system, and refuses to start
    when the database is behind.
- Verdict: shrunk. `Visitor.layer` asks for no `Features` list and no file
  system, and keeps the role check as the named exception to ADR 0011 rule 2
  (operator, 2026-12-25, ts-5bd138).

## /delivery

- Does: installs and upgrades numbered SQL features.
- Used by: no app delivers a table with it. All five apps still import it to
  pass `Features = []` to `/visitor`, which the next release makes
  unnecessary.
- Asks: a directory of migration files per feature, a second migrate step, and
  the owner pool.
- Verdict: keep for now (operator, 2026-12-21, ts-dfb4b0). ts-68443a asks again
  after one app adopts the reworked `/auth`.

## /auth, /auth/api, /auth/http

- Does: sessions and password sign-in, their `HttpApi` contract and cookies.
- Used by: no app.
- Asks:
  - Schemas `auth` and `auth_private`, installed through `/delivery`.
  - The extension `pgsodium` for passwords.
  - `/visitor` and the owner pool.
  - Optional env: `SESSION_IDLE_LIFETIME`, `SESSION_ABSOLUTE_LIFETIME`,
    `SESSION_REFRESH_INTERVAL`.
- Verdict: shrink. The app owns the tables and copies starter SQL once
  (operator, 2026-12-21, ts-dfb4b0; work in ts-c2305a).

## /mail

- Does: `Mailer` adapters, templated mail with a per-address cap, the
  invitation task.
- Used by: setlist, postgres.garden, dfg.rocks, effect-web-template.
- Asks:
  - Peers `nodemailer`, `html-to-text`, `lodash.template`, `mjml`.
  - Env: `EMAIL_FROM`, `MAIL_PROVIDER` or `NODE_ENV`,
    `CLOUDFLARE_EMAIL_API_TOKEN` in production.
  - The app's templates. A `RateLimiter`, unless the cap is off.
  - In development, a `.ethereal` account file that the module writes.
- Verdict: keep (operator, 2026-12-25, ts-f4154a).

## /worker

- Does: runs graphile-worker in the server process; Effect tasks with job spans.
- Used by: setlist, postgres.garden, dfg.rocks, effect-web-template.
- Asks: peer `graphile-worker`, a connection string, a crontab file.
- Verdict: keep (operator, 2026-12-25, ts-f4154a).

## /pageviews/server, /pageviews/client

- Does: a route that logs page-view beacons, and the browser sender.
- Used by: setlist, postgres.garden.
- Asks: peer `isbot` on the server; the app mounts the route.
- Verdict: keep (operator, 2026-12-25, ts-d85cbe).

## /liveview, /liveview/client, /liveview/mount

- Does: server-rendered Effect UI patched into the browser over a WebSocket.
- Used by: no app.
- Asks: Bun; the app's mounts and authentication for the gateway.
- Verdict: keep (operator, 2026-12-25, ts-d85cbe).

## /checker

- Does: security rules C1 to C8 against a live database, as a library and a CLI.
- Used by: dfg.codes (one test). `/visitor` and `/testing` import it.
- Asks, of an app that runs it: `DATABASE_URL` for the migration login,
  `DATABASE_VISITOR`, and for C3 a visitor surface file the app keeps. The CLI
  needs `@effect/platform-bun` and runs from this repository.
- Verdict: keep and rework on pg-introspection. It owns the static schema
  rules, pgTAP tests behaviour only, and an app runs it only if it wants to
  (operator, 2026-12-23, ts-8efd4a).

## /testing

- Does: `TestApp`, which resets a test database, installs, runs C1 to C8 and
  serves the app in process.
- Used by: no app.
- Asks: a database whose name ends in `_test`, an install effect, a visitor
  surface, `/visitor`'s env and roles.
- Verdict: cut (operator, 2026-12-17; work in ts-a92503).
