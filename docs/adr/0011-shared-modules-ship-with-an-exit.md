---
status: accepted
extends: 0008 (the app passes its own data in), 0010 (opt-in modules)
---

# Shared infrastructure ships as modules with options, and each module has an exit

Shared code can reach every app in two ways:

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
   optional peer dependencies and nothing else.
3. The source is readable from an app. The tagged commit holds `src/` next to
   `dist/`. Each subpath's `stompbox-source` export points at its source, so
   go-to-definition opens TypeScript, not compiled output.
4. Each module has an exit. An app can copy a module's source into its own
   tree and edit it. From then on the app no longer receives that module's
   fixes. The copy is done by hand, from the steps in the README. It is not a
   command.

## Considered options

- **Owned and synced, with a merge tool.** Rejected for this decision. The
  survey found no edit that a sync tool would need to keep.

## Consequences

- A copy of one module also needs the stompbox modules that it imports. The
  README gives the search that finds them.
- A difference that an option can express becomes an option, not a copy. A
  difference that an option cannot express is a reason to add an option.
- Rule 2 binds modules added after this ADR. Two existing modules break it.
  `/visitor` runs a startup check that reads the feature versions
  (`docs/delivery/design.md`). `/delivery` refuses to start an app whose
  database is behind the code (ADR 0007). Both stay until the user decides
  how they change.
- The same decision covers pg-sourcerer's generated Effect code. It stays
  self-contained by default, and a config switch makes it import stompbox. That
  change lives in pg-sourcerer, not in this repository.
