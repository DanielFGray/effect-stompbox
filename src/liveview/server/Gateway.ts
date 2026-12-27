/**
 * The render gateway: one Bun WebSocket per connection, translated to the
 * `LiveView` entity's RPCs (design: docs/liveview/entity-session.md).
 *
 *  - GET / → `Paint` → the SSR page embedding `__lv = {session, root, gen,
 *    events, user}`.
 *  - hello {gen, seq, user} → `Join` → the frame stream piped to the socket;
 *    the stream's end (a replacement's `bye`, or `error` after the budget)
 *    closes the socket.
 *  - event → `Event`.
 *
 * The session key rides the upgrade URL's `?session=` param (set by the
 * page's `__lv.session`); frames carry sequence numbers so a reconnecting
 * page replays the journal when the range is retained.
 *
 * The gateway is app-agnostic: it takes the component, mount-level services,
 * and an optional `presence` pair. A host that serves more than this protocol
 * passes a `route` that runs first and returns undefined to fall through.
 *
 * Bun only: it serves with `Bun.serve` and bundles the browser applier with
 * `Bun.build` once at startup.
 */
import {
	Array,
	Context,
	Duration,
	Effect,
	Fiber,
	Layer,
	Match,
	Option,
	Schema,
	Stream,
} from 'effect'

import type { Registry } from '../LiveMount.ts'
import { WireMessage } from '../Wire.ts'
import { LiveViewClient, liveviewLayer, type LiveViewHandle } from './Entity.ts'
import type { LiveComponent } from './Session.ts'

export interface GatewayOptions {
	readonly port: number
	/**
	 * The component every session mounts. Provide its services with
	 * `Component.provide`; a service it still needs is a type error here.
	 */
	readonly component: LiveComponent
	/** Its initial props; identity arrives later, over `hello`. */
	readonly props: unknown
	/** Mount-level services every session shares, such as `Renderer.slowPhases`. */
	readonly layer?: Layer.Layer<never> | undefined
	/** Maps a connection's user to the root's props; see liveviewLayer. */
	readonly identify?: ((user: string) => unknown) | undefined
	/** How long a session with no requests stays resident. */
	readonly entityMaxIdleTime?: Duration.Input | undefined
	/** Seconds an idle HTTP connection may live. SSE needs the ceiling (255);
	 * the default 10 would drop a quiet subscription between heartbeats. */
	readonly idleTimeout?: number | undefined
	/** The page's `<title>`. */
	readonly title: string
	/** CSS for the page's `<style>`. */
	readonly styles?: string | undefined
	/** The SSR page's claimed user. Without one the connection is anonymous. */
	readonly user?:
		| ((request: Request, sessionKey: string) => string | undefined)
		| undefined
	/** Tried before the gateway's own routes; undefined falls through. */
	readonly route?:
		| ((request: Request) => Response | Promise<Response> | undefined)
		| undefined
	/**
	 * The mounts the component may use. The browser runs their bodies, so an
	 * app that passes `mounts` also passes `client`.
	 */
	readonly mounts?: Registry | undefined
	/**
	 * The path of the app's browser entry, bundled in place of the default one.
	 * It calls `start({ mounts })` from `@danielfgray/stompbox/liveview/client`
	 * with the same registry the server gets, so the browser has the bodies.
	 */
	readonly client?: string | undefined
	/** Presence by connection: `join` on hello, `leave` on close. */
	readonly presence?:
		| {
				readonly join: (user: string) => Effect.Effect<void>
				readonly leave: (user: string) => Effect.Effect<void>
		  }
		| undefined
	/**
	 * Allowed `Origin` headers on WebSocket upgrade requests. Defaults to
	 * matching the request's `Host` header (requests without an `Origin` header
	 * are allowed for non-browser clients).
	 */
	readonly allowedOrigins?:
		| ReadonlyArray<string>
		| ((origin: string, request: Request) => boolean)
		| undefined
	/** Maximum number of concurrently active session keys accepted on `/live`. */
	readonly maxSessions?: number | undefined
}

/** `Bun.build` could not bundle the browser applier. */
export class ClientBundleFailed extends Schema.TaggedError<
	ClientBundleFailed,
	{ readonly brand: unique symbol }
>()('ClientBundleFailed', {
	cause: Schema.Defect(),
}) {}

/**
 * A running LiveView server: the SSR page, the browser bundle and the
 * WebSocket. Run one with `Layer.launch(Gateway.layer(options))`; closing the
 * layer's scope stops the server and closes every session.
 */
export class Gateway extends Context.Service<Gateway, { readonly url: URL }>()(
	'@danielfgray/stompbox/liveview/Gateway',
) {
	/** Serves `options.component` on `options.port` (0 picks a free port; read it from `url`). */
	static readonly layer = (options: GatewayOptions) =>
		Layer.effect(this, serve(options)).pipe(
			Layer.provide(
				liveviewLayer({
					component: options.component,
					props: options.props,
					identify: options.identify,
					entityMaxIdleTime: options.entityMaxIdleTime,
					layer: options.layer,
					mounts: options.mounts,
				}),
			),
		)
}

const serve = (options: GatewayOptions) =>
	Effect.gen(function* () {
		const client = yield* LiveViewClient
		// Bun's callbacks run outside any fiber; they run their effects with the
		// gateway's services.
		const context = yield* Effect.context()
		const runFork = Effect.runForkWith(context)
		const runPromise = Effect.runPromiseWith(context)

		// Built once at startup: per-request Bun.build is a CPU cost and a
		// failure point on the hot path.
		const build = yield* Effect.tryPromise({
			try: () =>
				Bun.build({
					entrypoints: [options.client ?? clientEntry],
					target: 'browser',
					format: 'esm',
				}),
			catch: (cause) => new ClientBundleFailed({ cause }),
		})
		const clientBundle = yield* Effect.fromOption(
			Array.head(build.outputs),
			() => new ClientBundleFailed({ cause: build.logs }),
		)

		/** Per-connection state: the claimed handle, and the user it joined as. */
		const connections = new Map<Bun.ServerWebSocket<SocketData>, LiveViewHandle>()
		const users = new Map<Bun.ServerWebSocket<SocketData>, string>()
		const activeSessions = new Map<string, number>()
		const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS
		/** The fiber draining each socket's Join stream. A closed socket must
		 * interrupt it: an un-interrupted stream keeps the RPC active, so the
		 * entity never goes idle and its mount Scope never closes. */
		const joinFibers = new Map<Bun.ServerWebSocket<SocketData>, Fiber.Fiber<void>>()

		const trackSession = (sessionKey: string): void => {
			activeSessions.set(sessionKey, (activeSessions.get(sessionKey) ?? 0) + 1)
		}

		const releaseSession = (sessionKey: string): void => {
			const count = (activeSessions.get(sessionKey) ?? 0) - 1
			if (count <= 0) activeSessions.delete(sessionKey)
			else activeSessions.set(sessionKey, count)
		}

		const joined = (socket: Bun.ServerWebSocket<SocketData>, user: string): void => {
			users.set(socket, user)
			if (options.presence !== undefined) runFork(options.presence.join(user))
		}

		const left = (socket: Bun.ServerWebSocket<SocketData>): void => {
			const user = users.get(socket)
			users.delete(socket)
			if (user !== undefined && options.presence !== undefined) {
				runFork(options.presence.leave(user))
			}
		}

		const send = (socket: Bun.ServerWebSocket<SocketData>, frame: unknown): void => {
			// Bun drops a frame and returns 0 when the socket's buffer is full; a
			// silent loss would look like a protocol bug.
			if (socket.send(JSON.stringify(frame)) === 0) {
				runFork(Effect.logError('dropped a frame: socket backpressure'))
			}
		}

		const connect = (
			socket: Bun.ServerWebSocket<SocketData>,
			join: { readonly gen: number; readonly seq: number; readonly user?: string },
		): void => {
			const handle = client.at(socket.data.sessionKey)
			connections.set(socket, handle)
			const fiber = runFork(
				// The stream ends when this connection is replaced (a `bye` frame
				// precedes it) or the session errors past its budget.
				Stream.runForEach(handle.join(join), (frame) =>
					Effect.sync(() => send(socket, frame)),
				).pipe(
					Effect.andThen(Effect.sync(() => socket.close(1000, 'stream ended'))),
					Effect.catchCause((cause) =>
						Effect.logError('join stream failed', cause).pipe(
							Effect.andThen(Effect.sync(() => socket.close(1011, 'session failed'))),
						),
					),
				),
			)
			joinFibers.set(socket, fiber)
			fiber.addObserver(() => joinFibers.delete(socket))
		}

		const page = (sessionKey: string, user: string | undefined) =>
			Effect.gen(function* () {
				const painted = yield* client.at(sessionKey).paint
				// `user` comes from the request; escaping `<` keeps a claimed name
				// such as `</script>` from closing the script element.
				const lv = JSON.stringify({
					session: sessionKey,
					root: painted.root,
					gen: painted.gen,
					events: painted.events,
					mounts: painted.mounts,
					commands: painted.commands,
					user,
				}).replaceAll('<', '\\u003c')
				return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${options.title}</title>
    ${options.styles === undefined ? '' : `<style>${options.styles}</style>`}
  </head>
  <body>
    <div id="app">${painted.html}</div>
    <script>window.__lv = ${lv}</script>
    <script src="/client.js"></script>
  </body>
</html>`
			})

		const onMessage = (socket: Bun.ServerWebSocket<SocketData>, message: WireMessage) =>
			Match.value(message).pipe(
				Match.discriminatorsExhaustive('type')({
					hello: (hello) => {
						if (connections.has(socket)) return
						// Never trust a client-claimed hello.user; use the identity
						// resolved server-side from the WebSocket upgrade request.
						const user = socket.data.user
						if (user !== undefined) joined(socket, user)
						connect(socket, {
							gen: hello.gen,
							seq: hello.seq,
							...(user === undefined ? {} : { user }),
						})
					},
					mountResult: (message) => {
						const handle = connections.get(socket)
						// A result belongs to a widget a joined session started.
						if (handle === undefined) return
						runFork(
							handle
								.result({ mid: message.mid, seq: message.seq, result: message.result })
								.pipe(
									Effect.catchCause((cause) =>
										Effect.logError('mount result forward failed', cause),
									),
								),
						)
					},
					event: (event) => {
						const handle = connections.get(socket)
						// An event before any hello: join fresh. The event itself is
						// dropped; the client sends hello first, so only a misbehaving
						// client lands here.
						if (handle === undefined) return connect(socket, { gen: 0, seq: 0 })
						runFork(
							handle
								.event({
									target: event.target,
									event: event.event,
									payload: event.payload,
								})
								.pipe(
									Effect.catchCause((cause) =>
										Effect.logError('event forward failed', cause),
									),
								),
						)
					},
				}),
			)

		const server = yield* Effect.acquireRelease(
			Effect.sync(() =>
				Bun.serve<SocketData>({
					port: options.port,
					idleTimeout: options.idleTimeout ?? 255,
					async fetch(request, server) {
						const routed = await options.route?.(request)
						if (routed !== undefined) return routed
						const url = new URL(request.url)
						if (url.pathname === '/client.js') {
							return new Response(clientBundle, {
								headers: { 'content-type': 'text/javascript' },
							})
						}
						if (url.pathname === '/live') {
							if (!isAllowedOrigin(request, url, options.allowedOrigins)) {
								return new Response('forbidden origin', { status: 403 })
							}
							const requested = url.searchParams.get('session')
							if (requested !== null && !SESSION_KEY_PATTERN.test(requested)) {
								return new Response('invalid session', { status: 400 })
							}
							const sessionKey = requested ?? crypto.randomUUID()
							if (!activeSessions.has(sessionKey) && activeSessions.size >= maxSessions) {
								return new Response('too many sessions', { status: 503 })
							}
							const user = options.user?.(request, sessionKey)
							if (server.upgrade(request, { data: { sessionKey, user } })) return
							return new Response('expected websocket', { status: 426 })
						}
						if (url.pathname === '/') {
							const sessionKey = crypto.randomUUID()
							const html = await runPromise(
								page(sessionKey, options.user?.(request, sessionKey)),
							)
							return new Response(html, { headers: { 'content-type': 'text/html' } })
						}
						return new Response('not found', { status: 404 })
					},
					websocket: {
						open(socket) {
							trackSession(socket.data.sessionKey)
						},
						message(socket, raw) {
							Option.match(decodeMessage(String(raw)), {
								onNone: () => runFork(Effect.logWarning('dropped a malformed message')),
								onSome: (message) => onMessage(socket, message),
							})
						},
						close(socket) {
							connections.delete(socket)
							releaseSession(socket.data.sessionKey)
							left(socket)
							// End the Join RPC with the socket, or the entity stays active forever.
							joinFibers.get(socket)?.interruptUnsafe()
							joinFibers.delete(socket)
						},
					},
				}),
			),
			(server) => Effect.promise(() => server.stop(true)),
		)

		yield* Effect.log(`${options.title} on ${server.url}`)
		return { url: server.url }
	})

const SESSION_KEY_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/
const DEFAULT_MAX_SESSIONS = 1024

const isAllowedOrigin = (
	request: Request,
	url: URL,
	allowedOrigins: GatewayOptions['allowedOrigins'],
): boolean => {
	const origin = request.headers.get('origin')
	if (origin === null) return true
	if (typeof allowedOrigins === 'function') return allowedOrigins(origin, request)
	if (allowedOrigins !== undefined) return allowedOrigins.includes(origin)
	try {
		const originUrl = new URL(origin)
		if (originUrl.origin === 'null') return false
		const expectedHost = request.headers.get('host') ?? url.host
		return originUrl.host === expectedHost
	} catch {
		return false
	}
}

interface SocketData {
	/** The validated session key, from ?session= or generated on upgrade. */
	readonly sessionKey: string
	/** The authenticated user resolved server-side from the upgrade request. */
	readonly user: string | undefined
}

/** The browser applier beside this module: `.ts` from source, `.js` from the
 * built package, where tsc has emitted the whole client folder. */
const clientEntry = Bun.fileURLToPath(
	new URL(
		`../client/entry.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`,
		import.meta.url,
	),
)

/** The client is untrusted: its messages are decoded once, here. */
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(WireMessage))
