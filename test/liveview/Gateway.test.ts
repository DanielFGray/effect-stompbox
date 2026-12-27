import { assert, expect, layer } from '@effect/vitest'
import { Effect, Layer, Option, Queue, Schema } from 'effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as HttpClient from 'effect/http/HttpClient'
import * as Socket from 'effect/socket/Socket'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html, HtmlCommand } from 'effect/ui/html'

import { FrameSchema } from '../../src/liveview/server/Entity.ts'
import { Gateway } from '../../src/liveview/server/Gateway.ts'
import { mounts, Title } from './fixtures/title.ts'

// The gateway on a loopback port, driven the way the browser applier drives
// it: GET the page, read `__lv`, open /live, send hello, send events.

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} })

const Counter = Html.component({
	name: 'Counter',
	model: Schema.Struct({ count: Schema.Int }),
	message: CounterMessage,
}).make({
	init: () => ({ count: 0 }),
	update: { ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }) },
	view: (h, model) =>
		h.div.children(
			h.button.on('click', CounterMessage.ClickedIncrement()).children('increment'),
			h.output.children(String(model.count)),
			h.button
				// Fault injection: a handler that throws fails the root, which is the
				// crash the session must restart from. Effect UI's update is
				// synchronous, so a throw is the only way to inject one.
				.on('click', () => {
					throw new Error('fixture crash')
				})
				.children('crash'),
		),
})

const served = Gateway.layer({
	port: 0,
	component: Counter,
	props: {},
	title: 'gateway test',
	user: (request) => new URL(request.url).searchParams.get('user') ?? undefined,
})

layer(
	Layer.mergeAll(served, FetchHttpClient.layer, Socket.layerWebSocketConstructorGlobal),
	{ excludeTestServices: true },
)('Gateway on a loopback port', (it) => {
	it.effect('escapes a claimed user in the page and serves the applier', () =>
		Effect.gen(function* () {
			const claimed = '</script><script>alert(1)</script>'
			const { html, state } = yield* openPage(`?user=${encodeURIComponent(claimed)}`)
			assert.notInclude(html, '<script>alert(1)')
			assert.deepStrictEqual(state.user, claimed)

			const { url } = yield* Gateway
			const bundle = yield* HttpClient.get(new URL('/client.js', url))
			assert.strictEqual(bundle.status, 200)
			assert.include(bundle.headers['content-type'], 'javascript')
		}),
	)

	it.effect('adopts a current page with no frames, then patches a click', () =>
		Effect.gen(function* () {
			const page = yield* openPage('')
			const live = yield* connect(page.state.session)
			yield* live.send({ type: 'hello', gen: page.state.gen, seq: 0 })
			yield* live.send(click(page.buttons.increment))
			// The first frame is the click's patch: a matched hello sent nothing.
			expect(yield* live.next).toMatchObject({
				type: 'ops',
				ops: expect.arrayContaining([
					expect.objectContaining({ op: 'setText', text: '1' }),
				]),
			})
		}).pipe(Effect.scoped),
	)

	it.effect('drops a malformed message and keeps the connection', () =>
		Effect.gen(function* () {
			const page = yield* openPage('')
			const live = yield* connect(page.state.session)
			// A hello without `seq` does not decode, so the gateway does not join on it.
			yield* live.sendRaw(JSON.stringify({ type: 'hello', gen: page.state.gen }))
			yield* live.send({ type: 'hello', gen: page.state.gen, seq: 0 })
			yield* live.send(click(page.buttons.increment))
			expect(yield* live.next).toMatchObject({ type: 'ops' })
		}).pipe(Effect.scoped),
	)

	it.effect('replays the missed frames to a reconnect, with no reset', () =>
		Effect.gen(function* () {
			const page = yield* openPage('')
			const patch = yield* Effect.gen(function* () {
				const first = yield* connect(page.state.session)
				yield* first.send({ type: 'hello', gen: page.state.gen, seq: 0 })
				yield* first.send(click(page.buttons.increment))
				return yield* first.next
			}).pipe(Effect.scoped)

			const second = yield* connect(page.state.session)
			// This client applied everything before the click's patch.
			yield* second.send({ type: 'hello', gen: page.state.gen, seq: patch.seq - 1 })
			assert.deepStrictEqual(yield* second.next, patch)
		}).pipe(Effect.scoped),
	)

	it.effect('restarts a crashed root with a reset and a fresh tree', () =>
		Effect.gen(function* () {
			const page = yield* openPage('')
			const live = yield* connect(page.state.session)
			yield* live.send({ type: 'hello', gen: page.state.gen, seq: 0 })
			yield* live.send(click(page.buttons.crash))
			expect(yield* live.next).toMatchObject({ type: 'reset', reason: 'crashed' })
			// The ops after a reset tear the dead tree down, then mount a fresh
			// one, possibly over several frames: wait for the count's new text.
			yield* live.next.pipe(
				Effect.repeat({
					until: (frame) => frame.type === 'ops' && frame.ops.some(freshCount),
				}),
				Effect.timeout('5 seconds'),
			)
		}).pipe(Effect.scoped),
	)

	it.effect('emits a single fatal error frame when restart budget is exceeded', () =>
		Effect.gen(function* () {
			const page = yield* openPage('')
			const live = yield* connect(page.state.session)
			yield* live.send({ type: 'hello', gen: page.state.gen, seq: 0 })
			let crashId = page.buttons.crash
			const waitFreshCrashId = Effect.gen(function* () {
				const texts = new Map<number, string>()
				const parents = new Map<number, number>()
				while (true) {
					const frame = yield* live.next
					if (frame.type !== 'ops') continue
					for (const op of frame.ops as ReadonlyArray<Record<string, unknown>>) {
						if (op.op === 'createText') texts.set(op.id as number, op.text as string)
						if (op.op === 'insert') parents.set(op.id as number, op.parent as number)
					}
					for (const [textId, text] of texts) {
						if (text === 'crash' && parents.has(textId)) return parents.get(textId)!
					}
				}
			}).pipe(Effect.timeout('5 seconds'))

			// 3 crashes allowed per 60s window; 4th triggers fatal error.
			for (let i = 0; i < 4; i++) {
				yield* live.send(click(crashId))
				if (i < 3) {
					crashId = yield* waitFreshCrashId
				}
			}
			const fatal = yield* live.next
			expect(fatal).toMatchObject({ type: 'error', fatal: true })
			// Reconnecting with seq=1 replays the whole journal: there must be
			// exactly one fatal error frame (no duplicate from onFatal + emit).
			const second = yield* connect(page.state.session)
			yield* second.send({ type: 'hello', gen: page.state.gen, seq: 1 })
			const seen: Array<typeof FrameSchema.Type> = []
			while (true) {
				const frame = yield* second.next.pipe(Effect.timeout('200 millis'), Effect.option)
				if (Option.isNone(frame)) break
				seen.push(frame.value)
			}
			expect(seen.filter((f) => f.type === 'error')).toHaveLength(1)
		}).pipe(Effect.scoped),
	)

	it.effect('rejects invalid session keys and mismatched Origin headers on upgrade', () =>
		Effect.gen(function* () {
			const { url } = yield* Gateway
			const wsUrl = new URL('/live?session=bad/session!', url)
			const badSession = yield* Effect.promise(() =>
				fetch(wsUrl, {
					headers: {
						upgrade: 'websocket',
						connection: 'upgrade',
						'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
						'sec-websocket-version': '13',
					},
				}),
			)
			expect(badSession.status).toBe(400)

			const validUrl = new URL(`/live?session=${crypto.randomUUID()}`, url)
			const badOrigin = yield* Effect.promise(() =>
				fetch(validUrl, {
					headers: {
						upgrade: 'websocket',
						connection: 'upgrade',
						origin: 'https://evil.example',
						'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
						'sec-websocket-version': '13',
					},
				}),
			)
			expect(badOrigin.status).toBe(403)
		}),
	)
})

layer(
	Layer.mergeAll(
		Gateway.layer({
			port: 0,
			component: Counter,
			props: {},
			title: 'limit test',
			maxSessions: 1,
			entityMaxIdleTime: '500 millis',
		}),
		FetchHttpClient.layer,
		Socket.layerWebSocketConstructorGlobal,
	),
	{ excludeTestServices: true },
)('Gateway session limit', (it) => {
	it.effect(
		'holds a session with no socket until its entity idles out',
		() =>
			Effect.gen(function* () {
				const { url } = yield* Gateway
				const status = HttpClient.get(url).pipe(Effect.map((response) => response.status))
				const page = yield* openPage('')

				// No socket was opened, and the session still counts.
				assert.strictEqual(yield* status, 503)
				const other = yield* connect(crypto.randomUUID())
				yield* other.send({ type: 'hello', gen: 0, seq: 0 })
				assert.strictEqual((yield* Effect.flip(other.next))._tag, 'SocketError')

				// The held session can still connect.
				const live = yield* connect(page.state.session)
				yield* live.send({ type: 'hello', gen: page.state.gen, seq: 0 })
				yield* live.send(click(page.buttons.increment))
				expect(yield* live.next).toMatchObject({ type: 'ops' })
			}).pipe(
				Effect.scoped,
				// With its socket closed, the entity idles out and frees the slot.
				Effect.andThen(
					Effect.gen(function* () {
						const { url } = yield* Gateway
						yield* HttpClient.get(url).pipe(
							Effect.map((response) => response.status),
							Effect.delay('500 millis'),
							Effect.repeat({ until: (status) => status === 200 }),
							Effect.timeout('20 seconds'),
						)
					}),
				),
			),
		30_000,
	)
})

const presenceEvents: Array<string> = []
layer(
	Layer.mergeAll(
		Gateway.layer({
			port: 0,
			component: Counter,
			props: {},
			title: 'identity test',
			user: (request) => request.headers.get('x-test-user') ?? undefined,
			presence: {
				join: (u) => Effect.sync(() => void presenceEvents.push(`join:${u}`)),
				leave: (u) => Effect.sync(() => void presenceEvents.push(`leave:${u}`)),
			},
		}),
		FetchHttpClient.layer,
		Socket.layerWebSocketConstructorGlobal,
	),
	{ excludeTestServices: true },
)('Gateway identity binding', (it) => {
	it.effect('ignores client-claimed hello.user when upgrade has no server user', () =>
		Effect.gen(function* () {
			presenceEvents.length = 0
			const page = yield* openPage('')
			const live = yield* connect(page.state.session)
			yield* live.send({
				type: 'hello',
				gen: page.state.gen,
				seq: 0,
				user: 'spoofed-admin',
			})
			yield* live.send(click(page.buttons.increment))
			expect(yield* live.next).toMatchObject({ type: 'ops' })
			expect(presenceEvents).toEqual([])
		}).pipe(Effect.scoped),
	)
})

// A field focused from `init`: the command is recorded before any browser
// is connected, so it must wait for the first page or the first Join.
const Search = Html.ref('Search.field', 'input')
const AutoFocusMessage = UiSchema.TaggedEnum({ ChangedQuery: { value: Schema.String } })
const AutoFocus = Html.component({
	name: 'AutoFocus',
	model: Schema.Struct({ query: Schema.String }),
	message: AutoFocusMessage,
}).make({
	init: ($) => $.set({ query: '' }).run(HtmlCommand.focus(Search, () => Component.noop)),
	update: { ChangedQuery: ($, { value }) => $.evolve({ query: value }) },
	view: (h, model) => h.div.children(h.input.ref(Search).value(model.query)),
})

const focusOp = expect.objectContaining({ op: 'command', name: 'focus' })

layer(
	Layer.mergeAll(
		Gateway.layer({ port: 0, component: AutoFocus, props: {}, title: 'focus test' }),
		FetchHttpClient.layer,
		Socket.layerWebSocketConstructorGlobal,
	),
	{ excludeTestServices: true },
)('Gateway element commands', (it) => {
	it.effect('puts a focus from init in the page, and not in the frames after', () =>
		Effect.gen(function* () {
			const { state } = yield* fetchPage('')
			expect(state.commands).toEqual([focusOp])
			const live = yield* connect(state.session)
			yield* live.send({ type: 'hello', gen: state.gen, seq: 0 })
			// The page ran the focus, so the connection carries nothing.
			const quiet = yield* live.next.pipe(Effect.timeout('300 millis'), Effect.option)
			assert.isTrue(Option.isNone(quiet))
		}).pipe(Effect.scoped),
	)

	it.effect('sends a focus from init after the snapshot when no page was served', () =>
		Effect.gen(function* () {
			const live = yield* connect(crypto.randomUUID())
			yield* live.send({ type: 'hello', gen: 0, seq: 0 })
			expect(yield* live.next).toMatchObject({ type: 'ready', root: 1 })
			expect(yield* live.next).toMatchObject({ type: 'reset' })
			expect(yield* live.next).toMatchObject({ type: 'ops' })
			expect(yield* live.next).toMatchObject({ type: 'ops', ops: [focusOp] })
		}).pipe(Effect.scoped),
	)
})

const TitleMessage = UiSchema.TaggedEnum({ ChangedTitle: { text: Schema.String } })
const TitleField = Html.component({
	name: 'TitleField',
	model: Schema.Struct({ text: Schema.String }),
	message: TitleMessage,
}).make({
	init: () => ({ text: 'draft' }),
	update: { ChangedTitle: ($, { text }) => $.evolve({ text }) },
	view: (h, model) =>
		h.div.children(
			h.div.onMount(
				Title({ text: model.text }).pipe(
					Mount.map((text) => TitleMessage.ChangedTitle({ text })),
				),
			),
		),
})

layer(
	Layer.mergeAll(
		Gateway.layer({
			port: 0,
			component: TitleField,
			props: {},
			title: 'mount test',
			mounts,
			client: Bun.fileURLToPath(new URL('./fixtures/client.ts', import.meta.url)),
		}),
		FetchHttpClient.layer,
		Socket.layerWebSocketConstructorGlobal,
	),
	{ excludeTestServices: true },
)('Gateway mounts', (it) => {
	it.effect('bundles the app’s own client entry, with its mounts', () =>
		Effect.gen(function* () {
			const { url } = yield* Gateway
			const bundle = yield* HttpClient.get(new URL('/client.js', url))
			assert.strictEqual(bundle.status, 200)
			assert.include(yield* bundle.text, 'title fixture body')
		}),
	)

	it.effect('lists the mount in the page and answers its result over the socket', () =>
		Effect.gen(function* () {
			const { state } = yield* fetchPage('')
			const [[mid, , name, args, seq] = []] = state.mounts
			expect({ name, args, seq }).toEqual({
				name: 'Title',
				args: { text: 'draft' },
				seq: 0,
			})

			const live = yield* connect(state.session)
			yield* live.send({ type: 'hello', gen: state.gen, seq: 0 })
			yield* live.send({ type: 'mountResult', mid, seq: 1, result: 'final' })
			expect(yield* live.next).toMatchObject({
				type: 'ops',
				ops: expect.arrayContaining([
					{ op: 'mountArgs', mid, ack: 1, args: { text: 'final' } },
				]),
			})
		}).pipe(Effect.scoped),
	)
})

layer(FetchHttpClient.layer, { excludeTestServices: true })('Gateway lifetime', (it) => {
	it.effect('stops serving when its layer closes', () =>
		Effect.gen(function* () {
			const { url } = yield* Gateway.pipe(Effect.provide(served), Effect.scoped)
			yield* Effect.flip(HttpClient.get(url))
		}),
	)
})

/** The page's `window.__lv`, as the browser applier reads it. */
const PageState = Schema.Struct({
	session: Schema.String,
	root: Schema.Int,
	gen: Schema.Int,
	events: Schema.Array(
		Schema.Tuple([Schema.Int, Schema.Record(Schema.String, Schema.Boolean)]),
	),
	user: Schema.optionalKey(Schema.String),
	commands: Schema.Array(Schema.Unknown),
	mounts: Schema.Array(
		Schema.Tuple([Schema.Int, Schema.Int, Schema.String, Schema.Unknown, Schema.Int]),
	),
})

const decodePageState = Schema.decodeUnknownEffect(Schema.fromJsonString(PageState))

/** GETs the SSR page and reads its state. */
const fetchPage = (query: string) =>
	Effect.gen(function* () {
		const { url } = yield* Gateway
		const html = yield* HttpClient.get(new URL(`/${query}`, url)).pipe(
			Effect.flatMap((response) => response.text),
		)
		const state = yield* Effect.fromOption(
			Option.fromNullishOr(/window\.__lv = (.*?)<\/script>/.exec(html)?.[1]),
		).pipe(Effect.flatMap(decodePageState))
		return { html, state }
	})

/** GETs the counter page and reads its state and the fixture's two buttons. */
const openPage = (query: string) =>
	Effect.gen(function* () {
		const { html, state } = yield* fetchPage(query)
		const button = (label: string) =>
			Option.fromNullishOr(
				new RegExp(`<button data-lv="(\\d+)"[^>]*><!--lv:\\d+-->${label}<`).exec(
					html,
				)?.[1],
			).pipe(Option.map(Number))
		const buttons = yield* Effect.fromOption(
			Option.all({ increment: button('increment'), crash: button('crash') }),
		)
		return { html, state, buttons }
	})

const click = (target: number) => ({
	type: 'event' as const,
	target,
	event: 'click',
	// The payload the browser applier sends for a click.
	payload: {
		button: 0,
		x: 0,
		y: 0,
		shift: false,
		ctrl: false,
		alt: false,
		meta: false,
		pointerId: -1,
		pointerType: '',
	},
})

const freshCount = Schema.is(
	Schema.Struct({ op: Schema.Literal('createText'), text: Schema.Literal('0') }),
)

const decodeFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(FrameSchema))

/**
 * Opens /live for a session. Frames arrive in order on `next`; the socket
 * closes with the enclosing scope.
 */
const connect = (session: string) =>
	Effect.gen(function* () {
		const { url } = yield* Gateway
		const live = new URL(`/live?session=${session}`, url)
		live.protocol = 'ws:'
		const socket = yield* Socket.makeWebSocket(live.href)
		const pull = yield* Socket.readerString(socket)
		const writer = yield* socket.writer
		const frames = yield* Queue.unbounded<
			typeof FrameSchema.Type,
			Socket.SocketError | Schema.SchemaError
		>()
		yield* pull.pipe(
			Effect.flatMap(Effect.forEach((raw) => decodeFrame(raw))),
			Effect.flatMap((batch) => Queue.offerAll(frames, batch)),
			Effect.forever,
			// A closed or failed reader fails `next` instead of leaving it waiting.
			Effect.catchCause((cause) => Queue.failCause(frames, cause)),
			Effect.forkScoped,
		)
		return {
			send: (message: Record<string, unknown>) => writer.write(JSON.stringify(message)),
			sendRaw: (text: string) => writer.write(text),
			// A frame that never comes fails the test here, not at vitest's timeout.
			next: Queue.take(frames).pipe(Effect.timeout('5 seconds')),
		}
	})
