---
status: accepted
supersedes: the template half of 0005
superseded_in_part_by: 0010 (the three-app rule)
---

# Shared code ships as packages when three apps carry it

ADR 0005 packaged only what Postgres buys. The failure boundary, database
error answers, tracing and the worker's job adapters stayed in the template,
owned by each app. In November 2026 they were ported by hand into setlist,
postgres.garden and dfg.rocks. The copies differed only in import paths and
per-app data (custom SQLSTATE codes, constraint names), and a review found a
port that had missed six endpoints. Decided by the user on 2026-11-13.

- Code with logic that three apps share ships in a versioned package,
  whatever it depends on. The app passes its own data in (for example its
  custom codes).
- Wiring stays in the template and the app: layer composition, routes,
  config. Tracing is wiring: its layers are composition each app tunes,
  so it stays in the template although three apps carry it (decided by the
  user on 2026-11-13).
- 0005's rule stands: no package only renames Effect.
