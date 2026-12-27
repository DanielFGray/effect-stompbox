import { Effect, Layer, Option, Redacted } from 'effect'
import * as HttpApiBuilder from 'effect/http-api/HttpApiBuilder'
import * as HttpApiError from 'effect/http-api/HttpApiError'
import * as HttpApiSecurity from 'effect/http-api/HttpApiSecurity'
import type * as Cookies from 'effect/http/Cookies'
import * as HttpEffect from 'effect/http/HttpEffect'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'

// The server's half of `SignedIn`, and the session cookie. Server only.
import { RequestSession, Visitor } from '../visitor/index.ts'
import { CurrentSession, SignedIn } from './api.ts'
import { type CreatedSession, Sessions } from './Sessions.ts'

/**
 * Implements `SignedIn`: validates the session cookie, then runs the
 * endpoint (payload decoding, handler and response encoding) in one
 * `Visitor.run` as the session's user. A typed error from the handler rolls
 * the transaction back and reaches the client with its own status.
 */
export const SignedInLive = Layer.effect(
	SignedIn,
	Effect.gen(function* () {
		const sessions = yield* Sessions
		const visitor = yield* Visitor
		return SignedIn.of({
			session: (httpEffect, { credential }) =>
				sessions.validate(Redacted.value(credential)).pipe(
					Effect.flatMap((found) =>
						Effect.fromOption(found, () => new HttpApiError.Unauthorized({})),
					),
					Effect.flatMap((session) =>
						visitor
							.run(httpEffect.pipe(Effect.provideService(CurrentSession, session)))
							.pipe(
								Effect.provideService(RequestSession, Option.some(session.sessionId)),
							),
					),
				),
		})
	}),
)

/** Optional overrides for `makeSessionCookie`. Defaults match `SignedIn`. */
export interface SessionCookieOptions {
	/** Cookie name. Defaults to `SignedIn.security.session.key` (`__Host-session`). */
	readonly name?: string
	/** Defaults to `true` (`__Host-` requires `Secure`). */
	readonly secure?: boolean
	/** Defaults to `'lax'`. */
	readonly sameSite?: 'lax' | 'strict' | 'none'
}

/** `__Host-` requires `Secure`, `Path=/` and no `Domain`. */
const attributes = {
	path: '/',
	secure: true,
	httpOnly: true,
	sameSite: 'lax',
} satisfies NonNullable<Cookies.Cookie['options']>

/**
 * Builds `set` and `clear` helpers for a session cookie. The defaults match
 * `SignedIn`'s security scheme (`__Host-session`, `Secure`, `HttpOnly`,
 * `SameSite=Lax`, `Path=/`).
 */
export const makeSessionCookie = (options: SessionCookieOptions = {}) => {
	const name = options.name ?? SignedIn.security.session.key
	const security =
		name === SignedIn.security.session.key
			? SignedIn.security.session
			: HttpApiSecurity.apiKey({ key: name, in: 'cookie' })
	const attrs = {
		...attributes,
		secure: options.secure ?? attributes.secure,
		sameSite: options.sameSite ?? attributes.sameSite,
	} satisfies NonNullable<Cookies.Cookie['options']>

	return {
		/** The cookie name this helper writes and clears. */
		name,
		/**
		 * Sets the cookie to a new session's token. It expires with the session's
		 * absolute expiry, which `validate` never moves, so no later request
		 * needs to set it again.
		 */
		set: (session: CreatedSession) =>
			HttpApiBuilder.securitySetCookie(security, session.token, {
				...attrs,
				expires: session.absoluteExpiresAt,
			}),

		/** Tells the browser to delete the cookie. Same name, path and flags, or the browser keeps it. */
		clear: HttpEffect.appendPreResponseHandler((_request, response) =>
			HttpServerResponse.expireCookie(response, name, attrs).pipe(Effect.orDie),
		),
	}
}

/**
 * Sets and clears the session cookie from a handler. The name and the
 * attributes come from `SignedIn`'s security scheme, so the cookie the
 * server sets is the one `SignedIn` reads.
 */
export const SessionCookie = makeSessionCookie()
