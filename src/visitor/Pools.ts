import { PgClient } from '@effect/sql-pg'
import { Config, Context, Effect, Layer, Option } from 'effect'
import * as Reactivity from 'effect/reactivity/Reactivity'
import type { SqlClient } from 'effect/sql/SqlClient'

/**
 * What `PgClient.make` returns: a `PgClient` that also carries `SqlClient`'s
 * tag, so an app can `Effect.provideService(SqlClient, pool)`. From
 * @effect/sql-pg 4.1.3, `PgClient` alone extends `SqlClient.Base`, not
 * `SqlClient`, and only this intersection matches the runtime value.
 */
type PoolClient = PgClient.PgClient & SqlClient

/**
 * A pool configured by `<prefix>_URL` and the optional `<prefix>_POOL_SIZE`.
 * Declared before the services, whose static layers call it while the classes
 * are defined.
 */
const pool = Effect.fnUntraced(function* (prefix: string) {
	const url = yield* Config.Redacted(`${prefix}_URL`)
	const size = yield* Config.option(Config.Int(`${prefix}_POOL_SIZE`))
	return yield* PgClient.make({ url, maxConnections: Option.getOrUndefined(size) })
})

/**
 * The API login's pool (ADR 0002). Requests reach the database only through
 * it, inside `Visitor.run`, which switches each transaction to the visitor
 * role. Configured by `AUTH_DATABASE_URL` and the optional
 * `AUTH_DATABASE_POOL_SIZE`.
 */
export class ApiPool extends Context.Service<ApiPool, PoolClient>()(
	'@danielfgray/stompbox/visitor/ApiPool',
) {
	static readonly layer = Layer.effect(this, pool('AUTH_DATABASE')).pipe(
		Layer.provide(Reactivity.layer),
	)
}

/**
 * The migration login's pool. It runs as the owner role, which owns the
 * tables, so row-level security does not limit it. Code that uses
 * it asks for it by name; nothing provides it as the default `SqlClient`.
 * Configured by `DATABASE_URL` and the optional `DATABASE_POOL_SIZE`. An app
 * that signs in through SQL functions does not need it at runtime.
 */
export class OwnerPool extends Context.Service<OwnerPool, PoolClient>()(
	'@danielfgray/stompbox/visitor/OwnerPool',
) {
	static readonly layer = Layer.effect(this, pool('DATABASE')).pipe(
		Layer.provide(Reactivity.layer),
	)
}
