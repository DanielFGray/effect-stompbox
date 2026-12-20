import { assert, describe, it } from '@effect/vitest'

import {
	initialReferrer,
	pageViewPayload,
	startPageViews,
} from '../../src/pageviews/client/index.ts'

describe('pageViewPayload', () => {
	it('has exactly the keys the server reads, with the time on page clamped at zero', () => {
		const payload = pageViewPayload(
			{ path: '/blog', previousPath: '/', startedAt: 100, referrerHost: 'example.org' },
			'123e4567-e89b-42d3-a456-426614174000',
			1300.4,
		)
		assert.deepStrictEqual(payload, {
			path: '/blog',
			previous_path: '/',
			time_on_page_ms: 1200,
			visit_id: '123e4567-e89b-42d3-a456-426614174000',
			referrer_host: 'example.org',
		})
		assert.strictEqual(
			pageViewPayload(
				{ path: '/', previousPath: '', startedAt: 500, referrerHost: '' },
				'v',
				400,
			).time_on_page_ms,
			0,
		)
	})
})

describe('initialReferrer', () => {
	const origin = 'https://dfg.example'

	it('keeps the path of a same-site referrer', () => {
		assert.deepStrictEqual(initialReferrer('https://dfg.example/blog/x', origin), {
			path: '/blog/x',
			host: '',
		})
	})

	it('keeps only the host of an external referrer', () => {
		assert.deepStrictEqual(initialReferrer('https://news.example/item?id=1', origin), {
			path: '',
			host: 'news.example',
		})
	})

	it('gives empty fields for no referrer or one that is not a URL', () => {
		assert.deepStrictEqual(initialReferrer('', origin), { path: '', host: '' })
		assert.deepStrictEqual(initialReferrer('not a url', origin), { path: '', host: '' })
	})
})

/**
 * Installs stub browser globals for `startPageViews`, which reads and writes
 * the window, document, navigator and sessionStorage objects directly.
 */
const stubBrowser = (referrer = '') => {
	const beacons: Array<{ url: string; body: Record<string, unknown> }> = []
	const listeners = new Map<string, Set<() => void>>()
	const add = (target: string) => (type: string, fn: () => void) => {
		const key = `${target}:${type}`
		listeners.set(key, (listeners.get(key) ?? new Set()).add(fn))
	}
	const remove = (target: string) => (type: string, fn: () => void) => {
		listeners.get(`${target}:${type}`)?.delete(fn)
	}
	const documentStub = {
		referrer,
		visibilityState: 'visible' as 'visible' | 'hidden',
		addEventListener: add('document'),
		removeEventListener: remove('document'),
	}
	const store = new Map<string, string>()
	const globals = {
		window: {
			location: { origin: 'https://dfg.example' },
			addEventListener: add('window'),
			removeEventListener: remove('window'),
		},
		document: documentStub,
		navigator: {
			doNotTrack: null,
			sendBeacon: (url: string, blob: Blob) => {
				void blob
					.text()
					.then((text) =>
						beacons.push({ url, body: JSON.parse(text) as Record<string, unknown> }),
					)
				return true
			},
		},
		sessionStorage: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => void store.set(key, value),
		},
	}
	const previous = new Map<string, PropertyDescriptor | undefined>()
	for (const [name, value] of Object.entries(globals)) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
		Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
	}
	const restore = () => {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor)
			else Reflect.deleteProperty(globalThis, name)
		}
	}
	const emit = (key: string) => {
		for (const fn of listeners.get(key) ?? []) fn()
	}
	return { beacons, documentStub, emit, restore }
}

describe('startPageViews', () => {
	it('sends the left page on navigation, then the current page once when the tab hides', async () => {
		const stub = stubBrowser()
		try {
			const tracker = startPageViews({
				endpoint: '/api/page-view',
				visitIdKey: 'test.visit-id',
				path: '/',
			})
			tracker.navigate('/blog')
			await new Promise((resolve) => setTimeout(resolve, 0))
			assert.strictEqual(stub.beacons.length, 1)
			const left = stub.beacons[0]?.body ?? assert.fail('no beacon for the left page')
			assert.deepStrictEqual(Object.keys(left).sort(), [
				'path',
				'previous_path',
				'referrer_host',
				'time_on_page_ms',
				'visit_id',
			])
			assert.strictEqual(left.path, '/')

			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			stub.emit('window:pagehide')
			await new Promise((resolve) => setTimeout(resolve, 0))
			assert.strictEqual(stub.beacons.length, 2)
			const current = stub.beacons[1]
			assert.strictEqual(current?.url, '/api/page-view')
			assert.strictEqual(current?.body.path, '/blog')
			assert.strictEqual(current?.body.previous_path, '/')

			tracker.stop()
		} finally {
			stub.restore()
		}
	})
})
