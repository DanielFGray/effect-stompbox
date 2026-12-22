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

- 15 pairs differ only by options: rules, probes, the crontab, cookie
  forwarding, the mail brand, the header name.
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
   module. Some modules do not meet it yet (see Consequences).
3. The source is readable from an app. A git install carries `src/` next to
   `dist/`, so an app can open `node_modules/@danielfgray/stompbox/src/`.
   Go-to-definition does not reach it yet. The build emits no declaration
   maps, and the `stompbox-source` export condition works only where a
   tsconfig sets `customConditions`. No app sets it.
4. Each module has an exit. An app can copy one module's `src/<module>/`
   folder into its own tree and edit it. The copy imports the other stompbox
   modules from the package, so those keep their fixes. The app stops
   receiving fixes to the copied module. The exit is a hand copy, not a
   command. The README gives the steps.

## Considered options

- **Owned and synced, with a merge tool.** Rejected for this decision. The
  survey found no edit that a sync tool would need to keep.

## Consequences

- A copy names the other modules through their subpaths, such as
  `@danielfgray/stompbox/db`. Each name the copy imports must come from that
  subpath's index. The copy of `/visitor` type-checks this way against the
  package's `checker`, `db` and `delivery`.
- A service key is a string, and that string is the runtime identity of the
  service in Effect. A copy keeps its key, so it works with the package
  modules that use the same service.
- A difference that an option can express becomes an option. A difference
  that an option cannot express is a reason to add an option.
- Rule 2 is not met today. `/visitor` runs a startup check that reads the
  feature versions (`docs/delivery/design.md`). `/delivery` refuses to start
  an app whose database is behind the code (ADR 0007). `/auth` and `/testing`
  import code from `/visitor`, so they run that check too. The user has not
  decided how these modules change. That question is open.
- Rule 3 is not met today: go-to-definition needs declaration maps in the build.
- The same decision covers pg-sourcerer's generated Effect code. It stays
  self-contained by default, and a config switch makes it import stompbox.
  That change lives in pg-sourcerer, not in this repository.
