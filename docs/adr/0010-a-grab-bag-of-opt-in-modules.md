---
status: accepted
supersedes: the three-app rule of 0008
---

# Stompbox is a grab-bag of opt-in modules

Stompbox holds the Effect modules and helpers that the user reuses across web
apps. ADR 0008 let code into a package only when three apps already carried
it. That rule fit the Postgres and auth code, which came from a survey of
existing apps. It blocks a module that starts in one project and is meant for
the next, such as `/liveview`. Decided by the user on 2026-12-05.

- A module ships when the user wants it reusable. No app count is required.
- Each module is a subpath with its own optional peer dependencies. An app that
  does not import a module installs and runs nothing for it.
- The rest of 0008 stands: the app passes its own data in, and wiring stays in
  the app. 0005's rule stands: no module only renames Effect.
- `docs/matrix/` stays as the evidence for the Postgres modules. Its "rule of
  three" terms record how those modules were chosen. They do not gate new ones.

## Consequences

- A module can ship before a second app uses it, so its API can change between
  minor versions while stompbox is 0.x.
