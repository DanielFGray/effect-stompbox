# stompbox - Agent Guidelines

## Runtime & Commands

- **Runtime**: Bun (`bun`, `bun run`, `bunx`).
- **Install**: `bun install` (runs `prepare`, which patches tsc and oxlint for Effect diagnostics).
- **Typecheck**: `bun run typecheck` (`tsc --noEmit`, Effect diagnostics via `@effect/tsgo`)
- **Lint**: `bun run lint` (`oxlint --type-aware`)
- **Format**: `bun run fmt` / `bun run fmt:check` (`oxfmt`)
- **Prepare / re-patch**: `bun run prepare` (`effect-tsgo patch --typescript --oxlint`)

`@effect/tsgo`, `typescript`, `oxlint` and `oxlint-tsgolint` are pinned to the
versions in the "Supported Package Versions" table of
`node_modules/@effect/tsgo/README.md`. Upgrade them together.

## Test databases

The test databases are declared in `cartridge.json`. Create them with
`ops dev db up` (needs an ops login from the last 2 hours); it writes
`VISITOR_*`, `DELIVERY_*` and `AUTH_*` URLs to `.env`.

Run the tests with `bun run test`.

## Releasing

Apps install stompbox from a GitHub tag (`github:DanielFGray/effect-stompbox#v<version>`), so a
change reaches them only once it is tagged and pushed.

1. Set `version` in package.json and commit it as `chore(release): <version>`.
2. Run `bun run release` on main. It runs the gate, builds `dist/` on a detached commit and
   tags it `v<version>` locally.
3. Push main and the tag: `git push origin main v<version>`. The user allows this push without
   asking, once the gate in step 2 has passed. This covers stompbox only: pushes to app
   repositories and deploys still need the user's approval.

# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

# Evidence for Quill

When Effect or TypeScript forces one of the workarounds listed in
`~/build/quill/doc/design.md#acceptance-test`, add one line to
`docs/quill-evidence.md`: the file and line, and which workaround.
