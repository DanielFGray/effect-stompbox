import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { PgClient } from '@effect/sql-pg'
import { Effect, Redacted, Schema, type Scope } from 'effect'
import * as Reactivity from 'effect/reactivity/Reactivity'
import type { SqlClient } from 'effect/sql/SqlClient'
import type { SqlError } from 'effect/sql/SqlError'

/**
 * A client on `url`, for the fixtures that need to read the catalog directly
 * rather than through the pool under test. The client closes with the scope.
 */
export const withClient = <A, E, R>(
	url: string,
	body: (sql: SqlClient) => Effect.Effect<A, E, R>,
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const sql = yield* PgClient.makeClient({ url: Redacted.make(url) })
			return yield* body(sql)
		}),
	).pipe(Effect.provide(Reactivity.layer))

/**
 * The cluster superuser's connection to the database at `databaseUrl`. A
 * test that plants a role needs `CREATEROLE`, which no app login has.
 *
 * `TEST_ADMIN_DATABASE_URL` supplies the URL when the environment provides
 * one. Otherwise the local `ops dev db` cluster is assumed: its superuser
 * password is the one `ops dev db` keeps beside the logins it wrote to
 * `.env`, so a test database that exists has one too.
 */
const adminUrl = (databaseUrl: string): string => {
	const target = new URL(databaseUrl)
	const configured = process.env.TEST_ADMIN_DATABASE_URL
	if (configured !== undefined) {
		const admin = new URL(configured)
		target.username = admin.username
		target.password = admin.password
		return target.toString()
	}
	const state = join(
		process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'),
		'roamancer',
		'dev-db.json',
	)
	let password: string | undefined
	try {
		password = Schema.decodeUnknownSync(
			Schema.Struct({
				logins: Schema.Record(Schema.String, Schema.String),
			}),
		)(JSON.parse(readFileSync(state, 'utf8'))).logins.postgres
	} catch (error) {
		throw new Error(
			`cannot read the local Postgres superuser from ${state}; ` +
				`set TEST_ADMIN_DATABASE_URL to a superuser URL on this database`,
			{ cause: error },
		)
	}
	if (password === undefined) {
		throw new Error(`${state} holds no postgres password; set TEST_ADMIN_DATABASE_URL`)
	}
	target.username = 'postgres'
	target.password = password
	return target.toString()
}

/** Runs `body` as the cluster superuser on the database at `databaseUrl`. */
export const withAdmin = <A, E, R>(
	databaseUrl: string,
	body: (sql: SqlClient) => Effect.Effect<A, E, R>,
) => withClient(adminUrl(databaseUrl), body)

/** A login a test made: its name follows no provisioner pattern, and its connection URL. */
export interface ProbeLogin {
	readonly name: string
	readonly url: string
}

/** The options on a probe login's membership in the visitor role. */
export interface ProbeMembership {
	readonly inherit?: boolean
	readonly set?: boolean
	readonly admin?: boolean
}

/**
 * Creates a login that is a member of `visitor` with `membership` (by default
 * `SET TRUE`, without `INHERIT` or `ADMIN`), and drops it when the scope
 * closes. The name holds no suffix the provisioner uses, so only a privilege
 * check can tell what the login is for.
 */
export const probeLogin = (
	databaseUrl: string,
	visitor: string,
	membership: ProbeMembership = {},
): Effect.Effect<ProbeLogin, SqlError, Scope.Scope> =>
	Effect.acquireRelease(
		Effect.gen(function* () {
			const name = `loginprobe${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
			const password = crypto.randomUUID().replaceAll('-', '')
			const target = new URL(databaseUrl)
			const database = databaseOf(target)
			yield* withAdmin(databaseUrl, (sql) =>
				Effect.gen(function* () {
					yield* sql.unsafe(
						`create role ${quote(name)} login noinherit password '${password}'`,
					)
					yield* sql.unsafe(
						`grant connect on database ${quote(database)} to ${quote(name)}`,
					)
					yield* sql.unsafe(
						`grant ${quote(visitor)} to ${quote(name)} with ` +
							`admin ${String(membership.admin ?? false)}, ` +
							`inherit ${String(membership.inherit ?? false)}, ` +
							`set ${String(membership.set ?? true)}`,
					)
				}),
			)
			target.username = name
			target.password = password
			return { name, url: target.toString() } satisfies ProbeLogin
		}),
		({ name }) =>
			withAdmin(databaseUrl, (sql) =>
				Effect.gen(function* () {
					// A grant on the database is a shared dependency, and DROP ROLE
					// refuses a role that still holds one.
					yield* sql.unsafe(
						`revoke connect on database ${quote(databaseOf(new URL(databaseUrl)))} from ${quote(name)}`,
					)
					yield* sql.unsafe(`drop role if exists ${quote(name)}`)
				}),
			).pipe(Effect.orDie),
	)

/** The owner of the connected database: `pg_database.datdba`, with no name derived from it. */
export const databaseOwner = (databaseUrl: string) =>
	withClient(databaseUrl, (sql) =>
		sql`select pg_get_userbyid(datdba) as name from pg_database where datname = current_database()`.pipe(
			Effect.flatMap(
				Schema.decodeUnknownEffect(
					Schema.Tuple([Schema.Struct({ name: Schema.String })]),
				),
			),
			Effect.map(([row]) => row.name),
		),
	)

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`

const databaseOf = (url: URL) => decodeURIComponent(url.pathname.replace(/^\//, ''))
