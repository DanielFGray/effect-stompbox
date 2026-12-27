/**
 * The durable LiveView entity: one entity per session id, owned by Effect's
 * cluster so it outlives any connection. The wire contract does not change —
 * the gateway translates the browser's JSON wire to three
 * RPCs:
 *
 *  - `Join {gen, seq}` → a stream of frames, resuming per the design doc's
 *    three cases (matching generation: live only; seq in the journal:
 *    replay then live; otherwise reset + snapshot);
 *  - `Event {target, event, payload}` → dispatched through the session's
 *    edge-validated path;
 *  - `Paint {}` → the SSR render (session tree, generation, events table),
 *    with the same settle budget as the pre-entity route.
 *
 * The behaviour runs once per entity activation — verified against
 * cluster/internal/entityManager.ts: the handler build sits inside the
 * per-address `ResourceRef`, so one entity key is one session. The mailbox
 * serializes dispatches, so two connections cannot interleave.
 *
 * Layer-composition order matters in 4.1: Runners first, then storage,
 * config last — the same composition `TestRunner.layer` uses.
 */
import { Cause, Context, Duration, Effect, Layer, Queue, Schema, Stream } from 'effect'
import * as Entity from 'effect/cluster/Entity'
import * as MessageStorage from 'effect/cluster/MessageStorage'
import * as RunnerHealth from 'effect/cluster/RunnerHealth'
import * as Runners from 'effect/cluster/Runners'
import * as RunnerStorage from 'effect/cluster/RunnerStorage'
import * as Sharding from 'effect/cluster/Sharding'
import * as ShardingConfig from 'effect/cluster/ShardingConfig'
import { Rpc } from 'effect/rpc'

import type { Registry } from '../LiveMount.ts'
import type { Frame } from '../Wire.ts'
import { serializeChildren } from './Serialize.ts'
import { type LiveComponent, makeSession, type UnsequencedFrame } from './Session.ts'

// ---------------------------------------------------------------------------
// Wire frames as a Schema: the RPC transport encodes the same JSON the
// browser speaks, so the gateway pipes rather than translates semantics.
// ---------------------------------------------------------------------------

export const FrameSchema = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('ops'),
		seq: Schema.Int,
		ops: Schema.Array(Schema.Unknown),
	}),
	Schema.Struct({
		type: Schema.Literal('ready'),
		seq: Schema.Int,
		root: Schema.Int,
		gen: Schema.Int,
	}),
	Schema.Struct({
		type: Schema.Literal('reset'),
		seq: Schema.Int,
		reason: Schema.Literals(['crashed', 'reconnect']),
	}),
	Schema.Struct({
		type: Schema.Literal('error'),
		seq: Schema.Int,
		fatal: Schema.Literal(true),
	}),
	Schema.Struct({
		type: Schema.Literal('bye'),
		seq: Schema.Int,
		reason: Schema.Literals(['replaced']),
	}),
])

export const LiveView = Entity.make('LiveView', [
	Rpc.make('Join', {
		payload: {
			gen: Schema.Int,
			seq: Schema.Int,
			/** The connection's claimed identity, if it has one. */
			user: Schema.optional(Schema.String),
		},
		success: FrameSchema,
		stream: true,
	}),
	Rpc.make('Event', {
		payload: {
			target: Schema.Int,
			event: Schema.String,
			payload: Schema.Unknown,
		},
	}),
	Rpc.make('Result', {
		payload: {
			mid: Schema.Int,
			seq: Schema.Int,
			result: Schema.Unknown,
		},
	}),
	Rpc.make('Paint', {
		payload: {},
		success: Schema.Struct({
			root: Schema.Int,
			gen: Schema.Int,
			html: Schema.String,
			/** `[node id, preventDefault by event]` for the page's `__lv.events`. */
			events: Schema.Array(
				Schema.Tuple([Schema.Int, Schema.Record(Schema.String, Schema.Boolean)]),
			),
			/** `[mid, node id, name, args, seq]` for the page's `__lv.mounts`. */
			mounts: Schema.Array(
				Schema.Tuple([Schema.Int, Schema.Int, Schema.String, Schema.Unknown, Schema.Int]),
			),
			/** Commands recorded before any connection, for `__lv.commands`. */
			commands: Schema.Array(Schema.Unknown),
		}),
	}),
])

// ---------------------------------------------------------------------------
// The bound on resident sessions.
// ---------------------------------------------------------------------------

/** A new session was refused: the process already holds `maxSessions`. */
export class TooManySessions extends Schema.TaggedError<
	TooManySessions,
	{ readonly brand: unique symbol }
>()('TooManySessions', {}) {}

const DEFAULT_MAX_SESSIONS = 1024

/**
 * The session keys this process holds. A session costs memory from its
 * entity's activation until the entity idles out, with or without a socket, so
 * a key is held for that long. A key is also held while a request that may
 * activate it is in flight, so concurrent requests cannot pass the bound.
 */
class SessionSlots extends Context.Service<SessionSlots>()(
	'@danielfgray/stompbox/liveview/SessionSlots',
	{
		make: (max: number) =>
			Effect.sync(() => {
				const held = new Set<string>()
				const resident = new Set<string>()
				return {
					/** Holds `key`, unless it is new and the process is full. */
					admit: (key: string): boolean => {
						if (!held.has(key) && held.size >= max) return false
						held.add(key)
						return true
					},
					activated: (key: string): void => {
						held.add(key)
						resident.add(key)
					},
					closed: (key: string): void => {
						held.delete(key)
						resident.delete(key)
					},
					/** Frees a held key whose request ended without activating it. */
					abandon: (key: string): void => {
						if (!resident.has(key)) held.delete(key)
					},
				}
			}),
	},
) {}

// ---------------------------------------------------------------------------
// The client handle the gateway consumes.
// ---------------------------------------------------------------------------

/** A frame as the RPC transport carries it; the gateway sends it as JSON. */
export type LiveFrame = typeof FrameSchema.Type

/**
 * Addresses one session's entity: `join` streams frames for one connection
 * (ending after a replacement's `bye`), `event` forwards one browser event
 * (serialized per entity by the mailbox), and `paint` serializes the current
 * tree for the SSR page. `join` and `paint` are the calls that create a
 * session, and fail with `TooManySessions` when the process is full.
 */
export class LiveViewClient extends Context.Service<LiveViewClient>()(
	'@danielfgray/stompbox/liveview/LiveViewClient',
	{
		make: Effect.gen(function* () {
			const sharding = yield* Sharding.Sharding
			const factory = yield* sharding.makeClient(LiveView)
			const slots = yield* SessionSlots
			return {
				at: (sessionId: string) => {
					const client = factory(sessionId)
					const abandon = Effect.sync(() => slots.abandon(sessionId))
					const admit = Effect.suspend(() =>
						slots.admit(sessionId) ? Effect.void : Effect.fail(new TooManySessions()),
					)
					return {
						join: (payload: Parameters<typeof client.Join>[0]) =>
							Stream.fromEffect(admit).pipe(
								Stream.flatMap(() => client.Join(payload)),
								Stream.ensuring(abandon),
							),
						event: client.Event,
						result: client.Result,
						paint: admit.pipe(Effect.andThen(client.Paint({})), Effect.ensuring(abandon)),
					}
				},
			}
		}),
	},
) {}

export type LiveViewHandle = ReturnType<LiveViewClient['Service']['at']>

// ---------------------------------------------------------------------------
// The layer.
// ---------------------------------------------------------------------------

/** Frames retained for reconnect replay. Each carries its sequence number. */
const JOURNAL_SIZE = 512

export const liveviewLayer = (options: {
	readonly component: LiveComponent
	readonly props: unknown
	/** How long an entity with no requests stays resident. */
	readonly entityMaxIdleTime?: Duration.Input | undefined
	/** The most sessions held at once, idle ones included (default 1024). */
	readonly maxSessions?: number | undefined
	/** Mount-level services every session shares; see makeSession. */
	readonly layer?: Layer.Layer<never> | undefined
	/**
	 * Maps a connection's claimed user to the root's props. The app owns its
	 * prop shape, so the entity names none of its fields: an app
	 * whose root takes `me` passes `(user) => ({ me: user })`.
	 */
	readonly identify?: ((user: string) => unknown) | undefined
	/** The mounts the component may use; see makeSession. */
	readonly mounts?: Registry | undefined
}) => {
	const idleTime = options.entityMaxIdleTime ?? Duration.minutes(2)
	// The cluster stack built first, so its services exist before Sharding
	// consumes them; the same layer value provided to both halves memoizes
	// one Sharding instance behind them.
	const cluster = Sharding.layer.pipe(
		Layer.provideMerge(Runners.layerNoop),
		Layer.provideMerge(MessageStorage.layerMemory),
		Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop]),
		Layer.provide(ShardingConfig.layer({ entityMaxIdleTime: idleTime })),
	)

	const slots = Layer.effect(
		SessionSlots,
		SessionSlots.make(options.maxSessions ?? DEFAULT_MAX_SESSIONS),
	)

	const entityHandlers = LiveView.toLayerQueue(
		Effect.gen(function* () {
			// The behaviour runs once per entity activation, and the mailbox
			// serializes dispatches. The session lives in the entity's own scope:
			// idling the entity out closes the mount.
			const session = yield* makeSession({
				component: options.component,
				props: options.props,
				layer: options.layer,
				mounts: options.mounts,
			})
			yield* Effect.addFinalizer(() => session.close)
			const { entityId } = yield* Entity.CurrentAddress
			const held = yield* SessionSlots
			held.activated(entityId)
			yield* Effect.addFinalizer(() => Effect.sync(() => held.closed(entityId)))

			const journal: Array<{ seq: number; frame: Frame }> = []
			let lastSeq = 0
			/** The current connection's frame queue; undefined until a Join. */
			let live: Queue.Queue<LiveFrame, Cause.Done> | undefined

			const number = (frame: UnsequencedFrame): Frame =>
				({ ...frame, seq: ++lastSeq }) as Frame

			session.setOnFrame((frame) => {
				const numbered = number(frame)
				journal.push({ seq: numbered.seq, frame: numbered })
				if (journal.length > JOURNAL_SIZE) journal.shift()
				if (live !== undefined) Queue.offerUnsafe(live, numbered)
			})
			session.setOnFatal(() => {
				if (live !== undefined) {
					Queue.endUnsafe(live)
				}
				live = undefined
			})

			return (queue, replier) =>
				Effect.gen(function* () {
					while (true) {
						const request = yield* Queue.take(queue)
						if (request.tag === 'Join') {
							// One connection per session: the new Join replaces the old.
							// The old stream receives bye and ends; its gateway closes
							// the socket.
							if (live !== undefined) {
								Queue.offerUnsafe(live, number({ type: 'bye', reason: 'replaced' }))
								Queue.endUnsafe(live)
								live = undefined
							}
							const mailbox = yield* Queue.make<LiveFrame, Cause.Done>()
							// The transport validated the payload against the Rpc's
							// Schema; the union's members are narrowed by tag, but the
							// mapped payload type is not, so this crosses as a cast.
							const { gen, seq, user } = request.payload as {
								gen: number
								seq: number
								user?: string
							}
							const inJournal = seq > 0 && journal.length > 0 && journal[0]!.seq <= seq
							if (gen > 0 && gen === session.generation()) {
								// The client's adopted DOM is current: live frames only.
							} else if (inJournal) {
								// The client missed a bounded range: replay after its seq.
								for (const entry of journal) {
									if (entry.seq > seq) Queue.offerUnsafe(mailbox, entry.frame)
								}
							} else {
								// Fresh or too stale: announce the root container id, reset,
								// and replay the whole tree, ids intact. One ops frame
								// carries the whole snapshot.
								Queue.offerUnsafe(
									mailbox,
									number({
										type: 'ready',
										root: session.host.container.id,
										gen: session.generation(),
									}),
								)
								const snapshot = session.host.snapshot()
								Queue.offerUnsafe(mailbox, number({ type: 'reset', reason: 'reconnect' }))
								Queue.offerUnsafe(
									mailbox,
									number({ type: 'ops', ops: snapshot }) as Frame,
								)
							}
							// Commands from before any connection that no Paint took: all
							// of them with no page, those after the page's render with one.
							const early = session.host.endEarlyCommands()
							if (early.length > 0) {
								Queue.offerUnsafe(mailbox, number({ type: 'ops', ops: early }) as Frame)
							}
							live = mailbox
							yield* replier.succeed(request, Stream.fromQueue(mailbox))
							// Identity lands after the queue is live, so the props commit
							// reaches this connection instead of only the journal. The
							// session holds it across a crash restart.
							if (user !== undefined && options.identify !== undefined) {
								session.setProps(options.identify(user))
							}
						} else if (request.tag === 'Paint') {
							// SSR: wait for the mount's first commit, then serialize once
							// the commit generation stops moving, capped at the budget.
							yield* Effect.promise(() => session.firstFrame).pipe(
								Effect.timeoutOption(Duration.seconds(5)),
							)
							yield* Effect.promise(async () => {
								const budget = Date.now() + 150
								let last = session.generation()
								while (Date.now() < budget) {
									await new Promise((resolve) => setTimeout(resolve, 10))
									const current = session.generation()
									if (current === last) return
									last = current
								}
							})
							yield* replier.succeed(request, {
								root: session.host.container.id,
								gen: session.generation(),
								html: serializeChildren(session.roots()),
								events: session.eventsTable(),
								mounts: session.host.mounts.entries(),
								commands: session.host.takeEarlyCommands(),
							})
						} else if (request.tag === 'Event') {
							const { target, event, payload } = request.payload as {
								target: number
								event: string
								payload: unknown
							}
							session.dispatch({ target, event, payload })
							yield* replier.succeed(request, void 0)
						} else if (request.tag === 'Result') {
							const { mid, seq, result } = request.payload as {
								mid: number
								seq: number
								result: unknown
							}
							session.result({ mid, seq, result })
							yield* replier.succeed(request, void 0)
						}
					}
				})
		}),
		{ maxIdleTime: idleTime },
	).pipe(Layer.provide([cluster, slots]))

	const clientLayer = Layer.effect(LiveViewClient, LiveViewClient.make).pipe(
		Layer.provide([cluster, slots]),
	)

	return Layer.mergeAll(entityHandlers, clientLayer)
}
