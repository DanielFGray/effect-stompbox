---
status: accepted
---

# Features are delivered as versioned SQL in package-owned schemas

The package's SQL comes in features. A feature is a directory of numbered
migration files. The runner (`@danielfgray/stompbox/delivery`) installs and
upgrades every feature an app uses, the app's own migrations included, in
one transaction, as the owner role. It records each migration with a SHA-256
hash of its text, and refuses to run when a migration that already ran has
changed. The package owns the `stompbox` schema, which holds the runner's own
records. Auth tables are not a feature. The app owns them and migrates them
with graphile-migrate; stompbox ships starter auth SQL that the app copies
once (see the amendment below). The SQL API of each feature that the runner
delivers only grows: a release adds to it and never changes what an existing
name means. The full design and its tests are in `docs/delivery/design.md`.

Each of these is hard to undo once apps depend on it:

- **Package-owned schemas.** Apps write SQL against the objects of a delivered
  feature. Moving them later breaks every app's policies and functions.
- **An SQL API that only grows.** An app migration released against version 1
  must still run, unchanged, on a fresh install of version 3. A rename or a
  changed meaning breaks that app's history, which cannot be edited.
- **One transaction and a hash per migration.** The record table and its
  meaning are the runner's own contract with every database it has touched.

## Considered options

- **Copy the SQL into each app** (today's practice). Rejected: four apps hold
  diverging copies of the same auth functions, and a fix reaches none of the
  others.
- **Effect's `Migrator`.** Rejected: it keeps one history table per
  migration set, stores no hash, and takes its lock only after it creates the
  table, so two runners can both create it.
- **Objects in the app's `app_public` and `app_private` schemas.** Rejected:
  the package could not tell its objects from the app's, so it could not own
  their grants or check them after an upgrade.

## Consequences

- An app that adopts the starter auth SQL runs its copy in its own schema.
  The bridge function names in ADR 0004 stay the contract.
- A package release that needs a different shape adds a new name and keeps
  the old one working. Removing the old one is a decision for a major
  version, with its own migration path for apps.
- Migration files are limited to a subset of SQL that runs in one
  transaction, because `@effect/sql-pg` sends one statement at a time.
- The server refuses to start when a feature in the database is behind the
  code, and starts when it is ahead, so old code keeps running during a
  deploy.

## Amendment, 2026-12-21

The user decided the auth tables are not delivered by the runner. An app
owns its sessions and password tables, and migrates them with graphile-migrate
in its own schema. stompbox ships starter SQL for them, which the app copies
once. A copy gets no later fixes from the package. This is the same exit as
ADR 0011: a copy of the SQL is the app's to edit.

The runner stays for now. The user has not decided whether `/delivery` keeps
its role, so the rules above still apply to any feature it delivers.
