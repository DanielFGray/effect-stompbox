---
status: accepted
extends: 0008 (the app passes its own data in), 0010 (opt-in modules)
---

# Shared infrastructure ships as modules with options, and each module has an exit

Shared code can reach every app in two ways.

- **Package.** Stompbox ships the code. An app upgrades a tag to get a fix,
  and passes its differences in as options.
- **Owned and synced.** Each app copies the code and owns the copy. A sync
  tool merges later fixes into the copy, around the app's own edits.

The user chose the package on 2026-12-21. The survey behind the choice read
each app's copy of a shared module and compared it with the template's
module. It covered five apps and 19 pairs: rate limit, health and boot wait,
mail, worker, the loopback API client, and auth SQL.

- 15 pairs have differences that options can express: rules, probes, the
  crontab, cookie forwarding, the mail brand, the header name. Two of these
  pairs also show drift. The 3 drift-only pairs are counted separately.
- 3 pairs differ with no recorded reason. That is drift.
- 1 pair matches the template.
- 0 pairs carry a code edit that has a reason and that an option cannot
  express.

A sync tool would merge the 15 option differences and copy the 3 drifted
fixes back. No app needed to edit code. The survey did not compare session
code, because each app wrote its own. The evidence does not cover sessions.

## Decision

1. Shared infrastructure code ships as stompbox modules. A module takes
   options for what differs between apps. There is no sync tool.
2. Importing one module requires no checker, test setup, startup check or
   special files. An app that imports one module installs that module's
   optional peer dependencies and nothing else. This is the rule for every
   module, with one exception: building `Visitor.layer` checks the database
   role contract, because a wrong contract lets a request bypass row-level
   security. Some modules do not meet the rule yet (see Consequences).
3. The source is readable TypeScript on go-to-definition. A release carries
   `src/` next to `dist/`, so the source sits in
   `node_modules/@danielfgray/stompbox/src/`. The build emits declaration
   maps that point there, so go-to-definition opens `src/*.ts`. The
   `stompbox-source` export condition works only where a tsconfig sets
   `customConditions`, and no app does.
4. Each module has an exit. An app can copy one module's `src/<module>/`
   folder into its own tree and edit it. The app then stops receiving fixes
   to that module. The copy's imports of other stompbox modules still resolve
   to the package. An edit in the copy reaches the app's own calls. It reaches
   a package module only through a service that the app provides under the
   same key. An edit to a plain function or class does not reach the package
   modules that use it. The exit is a hand copy, not a command. The README
   gives the steps.

## Considered options

- **Owned and synced, with a merge tool.** Rejected for this decision. The
  survey found no edit that a sync tool would need to keep.

## Consequences

- A copy names the other modules through their subpaths, such as
  `@danielfgray/stompbox/db`. Each name the copy imports must come from that
  subpath's index. A subpath index can load more than the file the import
  named. The copy of an import of `../db/DatabaseError.ts` loads `/db`'s
  index, which loads `Db.ts` and so `kysely`. The copy of `/mail`'s import of
  `../worker/Job.ts` loads `/worker`'s index, which loads `Runner.ts` and so
  `graphile-worker`. The copy therefore needs the
  optional peer dependencies of every subpath it now imports. For `/http` and
  `/auth/api`, which are meant for the client bundle, that puts `kysely` in
  browser code.
- Package modules import each other by relative path. After an app copies a
  module, the package modules that import it still run the package's code. To
  make an edit reach one of them, the app must also copy that module, or
  provide the service under the same key. The README gives the search that
  finds these modules.
- A service key is a string, and that string is the runtime identity of the
  service in Effect. A copy keeps its key, so it works with the package
  modules that use the same service.
- A difference that an option cannot express stays in the app. The app wraps
  the package module in its own code, which ADR 0008 keeps in the app. If a
  wrapper cannot express the difference, the app copies the module out
  (rule 4) and stops receiving that module's fixes.
- Rule 2 is not fully met today. Importing a module runs no startup checks.
  Building `Visitor.layer` in `/visitor` runs `startupCheck`. It checks the
  role contract (C1, C2 and the session-login check, ADR 0002) and fails
  with `StartupCheckFailed`. This check is the exception in rule 2. It also
  checks the feature versions with `versionsBehind`, which returns at once
  when the app lists no features, as every app does today. The layer still
  requires the `Features` list and a file system, which an app without
  delivery features should not have to provide. `TestApp.layer` in
  `/testing` always runs checker C1 to C8 and needs an approved `surface`;
  `/testing` is to be removed (`docs/scope.md`).
- The same decision covers pg-sourcerer's generated Effect code. It stays
  self-contained by default, and a config switch makes it import stompbox.
  That change lives in pg-sourcerer, not in this repository.
