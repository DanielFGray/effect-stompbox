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

	it('drops the path of a same-site referrer by default', () => {
		assert.deepStrictEqual(initialReferrer('https://dfg.example/s/secret-data', origin), {
			path: '',
			host: '',
		})
		assert.deepStrictEqual(initialReferrer('https://dfg.example/blog/x', origin), {
			path: '',
			host: '',
		})
	})

	it('maps a same-site referrer pathname when referrerPath is provided', () => {
		const label = (pathname: string) => (pathname.startsWith('/s/') ? '/s' : pathname)
		assert.deepStrictEqual(
			initialReferrer('https://dfg.example/s/secret-data', origin, label),
			{
				path: '/s',
				host: '',
			},
		)
		assert.deepStrictEqual(initialReferrer('https://dfg.example/blog/x', origin, label), {
			path: '/blog/x',
			host: '',
		})
	})

	it('keeps only the host of an external referrer and does not call referrerPath', () => {
		let called = false
		assert.deepStrictEqual(
			initialReferrer('https://news.example/item?id=1', origin, () => {
				called = true
				return 'unexpected'
			}),
			{
				path: '',
				host: 'news.example',
			},
		)
		assert.strictEqual(called, false)
	})

	it('keeps the host of an external opaque-origin referrer and does not call referrerPath', () => {
		let called = false
		assert.deepStrictEqual(
			initialReferrer('android-app://com.google.android.gm/', origin, () => {
				called = true
				return 'unexpected'
			}),
			{
				path: '',
				host: 'com.google.android.gm',
			},
		)
		assert.strictEqual(called, false)
	})

	it('gives empty fields for no referrer, an invalid URL, or an opaque origin', () => {
		let called = false
		const label = () => {
			called = true
			return 'unexpected'
		}
		assert.deepStrictEqual(initialReferrer('', origin, label), { path: '', host: '' })
		assert.deepStrictEqual(initialReferrer('not a url', origin, label), {
			path: '',
			host: '',
		})
		assert.deepStrictEqual(initialReferrer('data:text/plain,secret', 'null', label), {
			path: '',
			host: '',
		})
		assert.deepStrictEqual(initialReferrer('file:///tmp/secret', 'null', label), {
			path: '',
			host: '',
		})
		assert.strictEqual(called, false)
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
	const navigatorStub = {
		doNotTrack: null as string | null,
		sendBeacon: (url: string, blob: Blob) => {
			void blob
				.text()
				.then((text) =>
					beacons.push({ url, body: JSON.parse(text) as Record<string, unknown> }),
				)
			return true
		},
	}
	const store = new Map<string, string>()
	const globals = {
		window: {
			location: { origin: 'https://dfg.example' },
			addEventListener: add('window'),
			removeEventListener: remove('window'),
		},
		document: documentStub,
		navigator: navigatorStub,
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
	// sendBeacon's Blob is read asynchronously, so tests wait a tick before counting.
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
	return { beacons, documentStub, navigatorStub, emit, restore, settle }
}

const start = (path = '/', referrerPath?: (pathname: string) => string) =>
	startPageViews({
		endpoint: '/api/page-view',
		visitIdKey: 'test.visit-id',
		path,
		referrerPath,
	})

describe('startPageViews', () => {
	it('sends the left page on navigation, then the current page once when the tab hides', async () => {
		const stub = stubBrowser()
		try {
			const tracker = start('/')
			tracker.navigate('/blog')
			await stub.settle()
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
			await stub.settle()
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

	it('reports a visible-then-hidden departure once when pagehide runs first', async () => {
		const stub = stubBrowser()
		try {
			const tracker = start('/')
			// A link click to a new document: pagehide fires while still visible,
			// then visibilitychange reports hidden.
			stub.emit('window:pagehide')
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			await stub.settle()
			assert.strictEqual(stub.beacons.length, 1)
			assert.strictEqual(stub.beacons[0]?.body.path, '/')
			tracker.stop()
		} finally {
			stub.restore()
		}
	})

	it('reports a hidden-then-pagehide departure once', async () => {
		const stub = stubBrowser()
		try {
			const tracker = start('/')
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			stub.emit('window:pagehide')
			await stub.settle()
			assert.strictEqual(stub.beacons.length, 1)
			tracker.stop()
		} finally {
			stub.restore()
		}
	})

	it('reports the same page again after the tab is shown and hidden', async () => {
		const stub = stubBrowser()
		try {
			const tracker = start('/')
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			stub.documentStub.visibilityState = 'visible'
			stub.emit('document:visibilitychange')
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			await stub.settle()
			assert.strictEqual(stub.beacons.length, 2)
			assert.strictEqual(stub.beacons[1]?.body.path, '/')
			tracker.stop()
		} finally {
			stub.restore()
		}
	})

	it('does not resend the hidden page when the route changes while hidden', async () => {
		const stub = stubBrowser()
		try {
			const tracker = start('/')
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			tracker.navigate('/blog')
			await stub.settle()
			assert.strictEqual(stub.beacons.length, 1)
			assert.strictEqual(stub.beacons[0]?.body.path, '/')
			tracker.stop()
		} finally {
			stub.restore()
		}
	})

	it('drops a /s/<data> same-origin referrer from previous_path by default', async () => {
		const stub = stubBrowser('https://dfg.example/s/secret-playground-data')
		try {
			const tracker = start('/new')
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			await stub.settle()
			assert.strictEqual(stub.beacons.length, 1)
			assert.strictEqual(stub.beacons[0]?.body.previous_path, '')
			assert.strictEqual(stub.beacons[0]?.body.referrer_host, '')
			tracker.stop()
		} finally {
			stub.restore()
		}
	})

	it('uses referrerPath to label a same-origin referrer on the first record', async () => {
		const stub = stubBrowser('https://dfg.example/s/secret-playground-data')
		try {
			const tracker = start('/new', (pathname) =>
				pathname.startsWith('/s/') ? '/s' : pathname,
			)
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			await stub.settle()
			assert.strictEqual(stub.beacons.length, 1)
			assert.strictEqual(stub.beacons[0]?.body.previous_path, '/s')
			assert.strictEqual(stub.beacons[0]?.body.referrer_host, '')
			tracker.stop()
		} finally {
			stub.restore()
		}
	})

	it('stops reporting when the visitor opts out after startup', async () => {
		const stub = stubBrowser()
		try {
			const tracker = start('/')
			stub.navigatorStub.doNotTrack = '1'
			tracker.navigate('/blog')
			stub.documentStub.visibilityState = 'hidden'
			stub.emit('document:visibilitychange')
			stub.emit('window:pagehide')
			await stub.settle()
			assert.strictEqual(stub.beacons.length, 0)
			tracker.stop()
		} finally {
			stub.restore()
		}
	})
})
