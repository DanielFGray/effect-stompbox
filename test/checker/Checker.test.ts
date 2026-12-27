import { assert, describe, it } from '@effect/vitest'
import { Config, ConfigProvider, Data, Effect } from 'effect'
import { SqlClient } from 'effect/sql/SqlClient'

import { c7 } from '../../src/checker/Functions.ts'
import type { Finding } from '../../src/checker/index.ts'
import { c1, roleContract } from '../../src/checker/Roles.ts'
import { probeLogin, withClient } from '../support/database.ts'

// Each case plants objects on the test database inside a transaction that it
// rolls back, so no later suite sees them.
class Rollback<A> extends Data.TaggedError('Rollback')<{ readonly value: A }> {}

const rolledBack = <A, E, R>(body: (sql: SqlClient) => Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const url = yield* Config.String('TESTING_DATABASE_URL')
		return yield* withClient(url, (sql) =>
			sql
				.withTransaction(
					body(sql).pipe(
						Effect.provideService(SqlClient, sql),
						Effect.flatMap((value) => Effect.fail(new Rollback({ value }))),
					),
				)
				.pipe(Effect.catchIf(isRollback<A>, ({ value }) => Effect.succeed(value))),
		)
	})

const isRollback = <A>(error: unknown): error is Rollback<A> => error instanceof Rollback

const contract = Effect.gen(function* () {
	const visitor = yield* Config.String('TESTING_DATABASE_VISITOR')
	return yield* roleContract.pipe(
		Effect.provideService(
			ConfigProvider.ConfigProvider,
			ConfigProvider.fromUnknown({ DATABASE_VISITOR: visitor }),
		),
	)
})

const about = (findings: ReadonlyArray<Finding>) =>
	findings
		.filter(({ object }) => object.includes('checkerprobe'))
		.map(({ object, problem }) => `${object}: ${problem}`)

describe('checker', () => {
	it.live('C1 reports a column grant made to an API login', () =>
		Effect.gen(function* () {
			const api = yield* Config.String('TESTING_AUTH_DATABASE_URL')
			const visitor = yield* Config.String('TESTING_DATABASE_VISITOR')
			const login = yield* probeLogin(api, visitor)
			const found = yield* rolledBack((sql) =>
				Effect.gen(function* () {
					yield* sql`create schema checkerprobe`
					yield* sql`create table checkerprobe.people (id int, email text)`
					yield* sql.unsafe(
						`grant select (email) on checkerprobe.people to "${login.name}"`,
					)
					return about(yield* c1(yield* contract))
				}),
			)
			assert.deepStrictEqual(found, [
				`column checkerprobe.people.email: holds SELECT through ${login.name}`,
			])
		}).pipe(Effect.scoped),
	)

	it.live('C7 rejects a search_path that holds only pg_temp', () =>
		Effect.gen(function* () {
			const found = yield* rolledBack((sql) =>
				Effect.gen(function* () {
					yield* sql`create schema checkerprobe`
					yield* sql`create function checkerprobe.f() returns int language sql
						security definer set search_path = pg_temp as 'select 1'`
					return about(yield* c7(yield* contract))
				}),
			)
			assert.deepStrictEqual(found, [
				'function checkerprobe.f(): its search_path contains only pg_temp',
			])
		}),
	)

	it.live('C7 reads a quoted schema name with a comma as one search_path entry', () =>
		Effect.gen(function* () {
			const { closed, open } = yield* rolledBack((sql) =>
				Effect.gen(function* () {
					const roles = yield* contract
					yield* sql`create schema "checkerprobe,b"`
					yield* sql`create function "checkerprobe,b".f() returns int language sql
						security definer set search_path = "checkerprobe,b", pg_temp as 'select 1'`
					const closed = about(yield* c7(roles))
					yield* sql.unsafe(
						`grant create on schema "checkerprobe,b" to "${roles.visitor}"`,
					)
					return { closed, open: about(yield* c7(roles)) }
				}),
			)
			assert.deepStrictEqual(closed, [])
			assert.deepStrictEqual(open, [
				'function "checkerprobe,b".f(): the visitor can create objects in schema "checkerprobe,b" on its search_path',
			])
		}),
	)
})
