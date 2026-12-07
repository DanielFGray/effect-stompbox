# Effect workarounds, as evidence for Quill

Each line names a place where Effect or TypeScript forced one of the
workarounds in `~/build/quill/doc/design.md#acceptance-test`.

- `~/build/effect-web-template/server/requestDatabase.ts:13-16`: string-keyed
  Context. The visitor handle service is registered under the string
  `'CurrentDb'`.
- `src/testing/TestApp.ts:109`: E erased at the boundary.
  `HttpRouter.asHttpEffect` types its errors as `unknown`, so the caller
  catches everything and sorts it at run time (respondable or defect). The
  typed form, `HttpRouter.toHttpEffect`, keeps per-request requirements as a
  generic `Exclude` that TypeScript cannot reduce to `never`.
- `src/liveview/LiveMount.ts:75` and `:98`: type-level programming to get a
  decoder from a type. `Mount.make` and `Mount.makeStream` compute their option
  types from the args input, and a wrapper generic over that input cannot
  satisfy the computation, so it casts the options to `never`.
