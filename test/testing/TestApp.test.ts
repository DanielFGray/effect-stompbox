import { assert, it } from '@effect/vitest'
import { Config, ConfigProvider, Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql/SqlClient'

import { TestApp, TestDatabaseUnsafe } from '../../src/testing/index.ts'
import { OwnerPool } from '../../src/visitor/index.ts'

// The test database is declared in cartridge.json (`ops dev db up`).
const settings = ConfigProvider.layer(
	ConfigProvider.fromEnv().pipe(ConfigProvider.nested('TESTING')),
)

/**
 * An install step of the app's own, not stompbox delivery: the runner's
 * default-privilege revoke (check C4), then a schema and a row. Graphile-migrate
 * apps run their committed migrations in this position.
 */
const install = Effect.gen(function* () {
	const sql = yield* SqlClient
	yield* sql`alter default privileges revoke execute on functions from public`
	yield* sql`create schema install_probe`
	yield* sql`create table install_probe.items (id integer primary key, name text not null)`
	yield* sql`insert into install_probe.items (id, name) values (1, 'from-install')`
})

// The install step grants the visitor nothing, so its own schema is not in the
// visitor's reach. The host's public schema is.
const live = TestApp.layer(Layer.empty, {
	install,
	surface: ['schema public'],
}).pipe(Layer.provide(settings))

it.effect('runs an install step that is not stompbox delivery', () =>
	Effect.gen(function* () {
		const sql = yield* OwnerPool
		const rows = yield* sql`select id, name from install_probe.items`.pipe(
			Effect.flatMap(
				Schema.decodeUnknownEffect(
					Schema.Array(Schema.Struct({ id: Schema.Int, name: Schema.String })),
				),
			),
		)
		assert.deepStrictEqual(rows, [{ id: 1, name: 'from-install' }])
	}).pipe(Effect.provide(live)),
)

/**
 * The same app with an install step that leaves a table the visitor can read
 * without row-level security, so the checks reject it.
 */
const unsafe = TestApp.layer(Layer.empty, {
	install: Effect.gen(function* () {
		const sql = yield* SqlClient
		const visitor = yield* Config.String('DATABASE_VISITOR')
		yield* sql`alter default privileges revoke execute on functions from public`
		yield* sql`create schema unsafe_probe`
		yield* sql`create table unsafe_probe.items (id integer primary key)`
		const role = `"${visitor.replaceAll('"', '""')}"`
		yield* sql.unsafe(`grant usage on schema unsafe_probe to ${role}`)
		yield* sql.unsafe(`grant select on table unsafe_probe.items to ${role}`)
	}),
	surface: ['schema public'],
}).pipe(Layer.provide(settings))

it.effect('names each finding when the checks reject the database', () =>
	Effect.gen(function* () {
		const error = yield* Effect.scoped(Layer.build(unsafe)).pipe(Effect.flip)
		assert.instanceOf(error, TestDatabaseUnsafe)
		if (error instanceof TestDatabaseUnsafe) {
			assert.include(
				error.message,
				'C5 table unsafe_probe.items: the visitor holds SELECT and row-level security is disabled',
			)
		}
	}),
)
