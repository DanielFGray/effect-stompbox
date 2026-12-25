# stompbox

A grab-bag of Effect modules and helpers for web apps: the ones I reach for on
every project, versioned in one package so a fix reaches every app through an
upgrade.

Each subpath stands alone. An app imports the modules it wants, installs only
their peer dependencies, and owns everything else as plain Effect code.

## What is in it

- **Postgres and row-level security**: `/db`, `/visitor`, `/checker`, `/testing`.
- **Auth**: `/auth`, `/auth/api`, `/auth/http`.
- **HTTP**: `/http`, `/http/server`, `/http/client`.
- **Mail and jobs**: `/mail`, `/delivery`, `/worker`.
- **Page views**: `/pageviews/server` (the beacon route and its log record),
  `/pageviews/client` (the framework-free sender; `docs/pageviews/`).
- **Server-owned UI**: `/liveview` (Effect UI rendered on the server, patched
  into the browser over a WebSocket; Bun only; `docs/liveview/`).

The Postgres modules began as a survey of seven apps (`docs/matrix/`); five
apps depend on stompbox now.

## Scope

`docs/scope.md` lists each subpath, what it asks of an app, and whether it
stays, shrinks or goes. A council review comes before the code of a new
package.

The open check for the whole package: someone other than the author builds a
multi-user app from the docs alone.

## Copying a module out

The source of each module is in `src/<module>/` in the tagged commit. An app
that installs the package has the same folder under
`node_modules/@danielfgray/stompbox/src/`. A copy is the exit. It is a hand
edit, not a command. After it, the app stops receiving that module's fixes
(ADR 0011).

1. Copy `src/<module>/` into your app's source tree.
2. Find the stompbox folders the copy imports from:
   `rg -o -r '$2' "from '(\.\./)+([A-Za-z]+)/" <copy> --no-filename | sort -u`.
   The pattern matches only a folder name followed by `/`, so a nested file
   such as `../index.ts` or `../../db` without a trailing path is not listed.
   Skip the copy's own name if it appears. Each name left is a stompbox module.
3. Rewrite each such import to its subpath. For example,
   `from '../db/index.ts'` becomes `from '@danielfgray/stompbox/db'`. The
   subpath's index must export every name the copy imports from it. The index
   can load more than the file the import named, so the copy also needs the
   optional peer dependencies of every subpath it now imports (see
   `package.json`). `/http` and `/auth/api` are meant for the browser bundle,
   and their copies then load `kysely`.
4. Change the app's imports of `@danielfgray/stompbox/<module>` so they point
   at the copy. The app keeps its other stompbox imports.
5. Run the app's type-check, then start the app and load the copy. The
   type-check does not show a missing peer dependency, which fails only when
   the module loads.
6. Commit the copy. Keep the `@danielfgray/stompbox/...` service keys in the
   copy as they are. They identify the services at runtime. To port a later
   fix, read the stompbox tag log for that module and apply the change by hand.
7. Know what an edit reaches. An edit in the copy changes what your app calls
   directly. Other package modules still import the original module. An edit
   reaches them if your app provides the service under the same key, or if
   you also copy those modules and point their imports at your local copy.
   Find the package modules that import a folder with
   `rg -l "from '(\.\./)+<module>/" node_modules/@danielfgray/stompbox/src`.

## Release

`bun run release` tags the version in `package.json` at HEAD as `v<version>`.
It runs typecheck, lint, format check and build, then commits the built `dist/` on a
temporary worktree and tags that commit. The current branch and the main
checkout do not move. The tag stays local: the command prints
`git push origin v<version>` for you to run. The test suite is not part of the
gate, so run it before you release.

The command refuses when the working tree has changes or the tag already
exists. Apps install the tag with `bun install --ignore-scripts`
(`docs/adr/0009-one-package-tagged-on-github.md`).

## Rules

- A module ships when it is worth reusing. It needs no count of apps first
  (ADR 0010).
- Each module is opt-in: its dependencies are optional peers, and an app that
  does not import it pays nothing for it.
- Shared code ships as modules with options, and each module can be copied
  out and edited (ADR 0011).
- No module only renames Effect (ADR 0005).
- Auth, migrations and the worker require Postgres (ADR 0001).
- A second adapter for a service ships only when an app uses it or Effect
  provides it (ADR 0003).

Terms are in `GLOSSARY.md`. Decisions are in `docs/adr/`.
