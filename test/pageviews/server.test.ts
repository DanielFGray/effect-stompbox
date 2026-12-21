import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Logger, References } from 'effect'
import { HttpRouter } from 'effect/http'

import { pageViewRoute } from '../../src/pageviews/server/index.ts'

const path = '/api/page-view'
const visitId = '123e4567-e89b-42d3-a456-426614174000'
const pageView = {
	path: '/blog',
	previous_path: '/',
	time_on_page_ms: 1200,
	visit_id: visitId,
	referrer_host: '',
}
const chrome =
	'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/121.0.0.0 Safari/537.36'

/**
 * Posts `body` to the route and returns the status and each logged line. The
 * handler runs in its own runtime, so the capturing logger goes into its layer.
 */
const post = Effect.fnUntraced(function* (body: string, userAgent: string) {
	const logged: Array<{
		readonly message: unknown
		readonly annotations: Record<string, unknown>
	}> = []
	const logger = Logger.layer([
		Logger.make((options) => {
			logged.push({
				message: options.message,
				annotations: options.fiber.getRef(References.CurrentLogAnnotations),
			})
		}),
	])
	const web = HttpRouter.toWebHandler(
		pageViewRoute(path).pipe(Layer.provideMerge(logger)),
		{ disableLogger: true },
	)
	const response = yield* Effect.promise(() =>
		web.handler(
			new Request(`https://example.com${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'user-agent': userAgent },
				body,
			}),
		),
	)
	yield* Effect.promise(() => web.dispose())
	return { status: response.status, logged }
})

describe('page view route', () => {
	it.effect('logs one page_view record with the dashboard fields', () =>
		Effect.gen(function* () {
			const { status, logged } = yield* post(JSON.stringify(pageView), chrome)
			assert.strictEqual(status, 204)
			assert.strictEqual(logged.length, 1)
			const { message, annotations } = logged[0] ?? assert.fail('no page view was logged')
			assert.deepStrictEqual(message, ['Page view'])
			// The dashboard reads these keys by name: a rename breaks the Page views query.
			assert.deepStrictEqual(Object.keys(annotations).sort(), [
				'browser_family',
				'device_class',
				'event',
				'path',
				'previous_path',
				'referrer_host',
				'time_on_page_ms',
				'visit_id',
			])
			assert.strictEqual(annotations.event, 'page_view')
			assert.strictEqual(annotations.device_class, 'desktop')
			assert.strictEqual(annotations.browser_family, 'Chrome')
		}),
	)

	it.effect('logs nothing for a bot, and answers 204', () =>
		Effect.gen(function* () {
			const { status, logged } = yield* post(JSON.stringify(pageView), 'Googlebot')
			assert.strictEqual(status, 204)
			assert.strictEqual(logged.length, 0)
		}),
	)

	it.effect('discards a malformed beacon with 204 and logs nothing', () =>
		Effect.gen(function* () {
			const { status, logged } = yield* post('not a page view', chrome)
			assert.strictEqual(status, 204)
			assert.strictEqual(logged.length, 0)
		}),
	)
})
