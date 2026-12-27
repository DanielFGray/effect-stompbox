import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Option, Result } from 'effect'
import * as HttpEffect from 'effect/http/HttpEffect'
import * as HttpServerRequest from 'effect/http/HttpServerRequest'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'

import { makeSessionCookie, SessionCookie } from '../../src/auth/http.ts'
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
				expect(setErr._tag).toBe('DatabaseError')
				expect(setErr.message).toContain(String(MAX_PASSWORD_BYTES))

				const createErr = yield* passwords.createUser(bad).pipe(Effect.flip)
				expect(createErr._tag).toBe('DatabaseError')

				const signInErr = yield* passwords
					.signIn(Option.some('user-1'), bad)
					.pipe(Effect.flip)
				expect(signInErr._tag).toBe('InvalidCredentials')
			}
		}).pipe(Effect.provide(layer))
	})
})

describe('SessionCookie configuration', () => {
	const runCookie = (
		effect: Effect.Effect<void, never, HttpServerRequest.HttpServerRequest>,
	) =>
		Effect.gen(function* () {
			let captured: HttpServerResponse.HttpServerResponse | undefined
			yield* HttpEffect.toHandled(
				effect.pipe(Effect.as(HttpServerResponse.empty())),
				(_request, response) =>
					Effect.sync(() => {
						captured = response
					}),
			).pipe(
				Effect.provideService(
					HttpServerRequest.HttpServerRequest,
					HttpServerRequest.fromWeb(new Request('http://localhost/test')),
				),
			)
			return HttpServerResponse.toWeb(captured!).headers.getSetCookie()
		})

	const sampleSession = {
		sessionId: '00000000-0000-0000-0000-000000000001',
		token: '00000000-0000-0000-0000-000000000001.' + 'a'.repeat(64),
		expiresAt: new Date('2030-01-01T00:00:00Z'),
		absoluteExpiresAt: new Date('2030-01-02T00:00:00Z'),
	}

	it.effect('keeps __Host-session and secure defaults', () =>
		Effect.gen(function* () {
			expect(SessionCookie.name).toBe('__Host-session')
			const [setHeader] = yield* runCookie(SessionCookie.set(sampleSession))
			expect(setHeader).toContain('__Host-session=')
			expect(setHeader?.toLowerCase()).toContain('secure')
			expect(setHeader?.toLowerCase()).toContain('httponly')
			expect(setHeader?.toLowerCase()).toContain('samesite=lax')
			expect(setHeader?.toLowerCase()).toContain('path=/')

			const [clearHeader] = yield* runCookie(SessionCookie.clear)
			expect(clearHeader).toContain('__Host-session=;')
			expect(clearHeader?.toLowerCase()).toContain('secure')
		}),
	)

	it.effect('supports overriding name, secure, and sameSite on set and clear', () =>
		Effect.gen(function* () {
			const custom = makeSessionCookie({
				name: 'session',
				secure: false,
				sameSite: 'strict',
			})
			expect(custom.name).toBe('session')
			const [setHeader] = yield* runCookie(custom.set(sampleSession))
			expect(setHeader).toContain('session=')
			expect(setHeader).not.toContain('__Host-session=')
			expect(setHeader?.toLowerCase()).not.toContain('secure')
			expect(setHeader?.toLowerCase()).toContain('httponly')
			expect(setHeader?.toLowerCase()).toContain('samesite=strict')

			const [clearHeader] = yield* runCookie(custom.clear)
			expect(clearHeader).toContain('session=;')
			expect(clearHeader?.toLowerCase()).not.toContain('secure')
			expect(clearHeader?.toLowerCase()).toContain('samesite=strict')
		}),
	)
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
