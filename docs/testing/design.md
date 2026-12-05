# Testing: design

`@danielfgray/stompbox/testing` runs an app in process against a test
database. `TestApp.layer` resets the database, installs the app's schema,
runs checks C1 to C8, then serves the app from an in-process router.
`TestApp.client` gives each test client its own cookie jar.

## The install step

`TestApp.layer(app, { install, surface })` takes an install step:

```ts
readonly install: Effect.Effect<void, E, SqlClient | R>
```

It runs on the owner pool after the reset and before the checks. The app's
migrations and the package features both fit this shape:

- An app on stompbox delivery passes `deliver(features)`.
- An app on graphile-migrate runs its committed migrations:

  ```ts
  TestApp.layer(app, {
  	install: Effect.gen(function* () {
  		const sql = yield* SqlClient
  		for (const statement of committedMigrationStatements) {
  			yield* sql.unsafe(statement)
  		}
  	}),
  	surface,
  })
  ```

The step starts from an empty database: the reset drops every schema the
owner role owns except `public` and leaves the host's extensions alone. The
step's `SqlClient` is the owner pool, so its objects belong to the owner role,
as they do in production. The app never receives that pool as its `SqlClient`.

The step's error and requirement types join the layer's types. A failing
migration or a missing service is visible to whoever builds the layer; there
is no `unknown` error channel.

## The reset and its guard

The reset refuses a database whose name does not end in `_test`
(`NotATestDatabase`). It then drops the owner's schemas, so a test run never
inherits a table or a row from an earlier run.

## The checks

After the install step, C1 to C8 run against the installed database.
`surface` is the visitor surface the app approves for C3, one line per object
as `visitorReach` prints it. Any error fails the layer with
`TestDatabaseUnsafe`, whose message lists each finding; a line the surface
lists but the visitor no longer reaches is a review finding and does not fail
the layer.

## The app and its clients

`app` is the app's HTTP layer, such as `HttpApiBuilder.layer` with its handlers
and database layers. The layer provides the owner pool, so a test can read
what a request left in the database. `TestApp.client(api)` builds a typed
`HttpApiClient` against the in-process router; each call to it makes a new
cookie jar, so each client is one browser and nothing listens on a port.
