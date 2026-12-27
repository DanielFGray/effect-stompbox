import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Option, Result } from 'effect'

import { auth } from '../../src/auth/index.ts'
import { MAX_PASSWORD_BYTES, Passwords } from '../../src/auth/Passwords.ts'
import { Sessions } from '../../src/auth/Sessions.ts'
import { prepareSql } from '../../src/delivery/Splitter.ts'
import { OwnerPool } from '../../src/visitor/index.ts'

describe('Passwords max length guard', () => {
	const failingOwner = Layer.succeed(OwnerPool, (() => {
		throw new Error('OwnerPool must not be called for oversized passwords')
	}) as unknown as OwnerPool['Service'])

	const stubSessions = Layer.succeed(Sessions, {
		create: () => Effect.die('should not create session'),
		validate: () => Effect.succeedNone,
		revoke: () => Effect.void,
		revokeAll: () => Effect.void,
		deleteExpired: () => Effect.succeed(0),
	} as unknown as Sessions['Service'])

	const layer = Passwords.layer.pipe(
		Layer.provide(Layer.mergeAll(failingOwner, stubSessions)),
	)

	it.effect('rejects oversized ASCII and multi-byte UTF-8 passwords before SQL', () => {
		const asciiTooLong = 'a'.repeat(MAX_PASSWORD_BYTES + 1)
		// 257 * 4-byte emoji = 1028 bytes > 1024 bytes even though length < 1024.
		const utf8TooLong = '🔒'.repeat(Math.floor(MAX_PASSWORD_BYTES / 4) + 1)

		return Effect.gen(function* () {
			const passwords = yield* Passwords
			for (const bad of [asciiTooLong, utf8TooLong]) {
				const setErr = yield* passwords.set('user-1', bad).pipe(Effect.flip)
				expect(setErr._tag).toBe('InvalidOperation')
				expect(setErr.message).toContain(String(MAX_PASSWORD_BYTES))

				const createErr = yield* passwords.createUser(bad).pipe(Effect.flip)
				expect(createErr._tag).toBe('InvalidOperation')

				const signInErr = yield* passwords
					.signIn(Option.some('user-1'), bad)
					.pipe(Effect.flip)
				expect(signInErr._tag).toBe('InvalidCredentials')
			}
		}).pipe(Effect.provide(layer))
	})
})

describe('auth expires_at migration', () => {
	it.effect('discovers 0002-sessions-expires-at-index.sql as valid SQL', () =>
		Effect.gen(function* () {
			const files = yield* Effect.promise(() =>
				import('node:fs/promises').then((f) => f.readdir(auth.directory)),
			)
			expect(files.sort()).toEqual([
				'0001-sessions.sql',
				'0002-sessions-expires-at-index.sql',
			])
			const sql = yield* Effect.promise(() =>
				import('node:fs/promises').then((f) =>
					f.readFile(`${auth.directory}/0002-sessions-expires-at-index.sql`, 'utf8'),
				),
			)
			const prepared = prepareSql(sql, new Map())
			expect(Result.isSuccess(prepared)).toBe(true)
			expect(sql).toContain('auth_private.sessions (expires_at)')
		}),
	)
})
