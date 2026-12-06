/**
 * The durable LiveView entity: one entity per session id, owned by Effect's
 * cluster so it outlives any connection. The wire contract does not change —
 * the gateway (demo server) translates the browser's JSON wire to three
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
import { Cause, Context, Duration, Effect, Layer, Queue, Schema, Stream } from "effect"
import * as Entity from "effect/cluster/Entity"
import * as MessageStorage from "effect/cluster/MessageStorage"
import * as RunnerHealth from "effect/cluster/RunnerHealth"
import * as RunnerStorage from "effect/cluster/RunnerStorage"
import * as Runners from "effect/cluster/Runners"
import * as Sharding from "effect/cluster/Sharding"
import * as ShardingConfig from "effect/cluster/ShardingConfig"
import { Rpc, RpcSchema } from "effect/rpc"
import type { Component } from "effect/ui"
import type { Frame, Op } from "../Wire.ts"
import { makeSession, type UnsequencedFrame } from "./Session.ts"
import { serializeChildren } from "./Serialize.ts"

// ---------------------------------------------------------------------------
// Wire frames as a Schema: the RPC transport encodes the same JSON the
// browser speaks, so the gateway pipes rather than translates semantics.
// ---------------------------------------------------------------------------

export const FrameSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ops"),
    seq: Schema.Number,
    ops: Schema.Array(Schema.Unknown)
  }),
  Schema.Struct({
    type: Schema.Literal("ready"),
    seq: Schema.Number,
    root: Schema.Number,
    gen: Schema.Number
  }),
  Schema.Struct({
    type: Schema.Literal("reset"),
    seq: Schema.Number,
    reason: Schema.Literals(["crashed", "reconnect"])
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    seq: Schema.Number,
    fatal: Schema.Literal(true)
  }),
  Schema.Struct({
    type: Schema.Literal("bye"),
    seq: Schema.Number,
    reason: Schema.Literals(["replaced"])
  })
])

export const LiveView = Entity.make("LiveView", [
  Rpc.make("Join", {
    payload: {
      gen: Schema.Number,
      seq: Schema.Number,
      /** The connection's claimed identity, if it has one. */
      user: Schema.optional(Schema.String)
    },
    success: FrameSchema,
    stream: true
  }),
  Rpc.make("Event", {
    payload: {
      target: Schema.Number,
      event: Schema.String,
      payload: Schema.Unknown
    }
  }),
  // Unknown rather than a struct: the runner-side reply encode failed an
  // in-proc schema transfer with a 4.1.7-internal empty-Objects issue; the
  // gateway validates the paint result at its edge instead.
  Rpc.make("Paint", {
    payload: {},
    success: Schema.Unknown
  })
])

// ---------------------------------------------------------------------------
// The client handle the gateway consumes.
// ---------------------------------------------------------------------------

export interface LiveViewHandle {
  /** Streams frames for one connection; ends after a replacement's `bye`. */
  readonly join: (options: {
    readonly gen: number
    readonly seq: number
    /** The connection's claimed identity; mapped to props by `identify`. */
    readonly user?: string | undefined
  }) => Stream.Stream<Frame, never>
  /** Forwards one browser event; serialized per entity by the mailbox. */
  readonly event: (message: {
    readonly target: number
    readonly event: string
    readonly payload: unknown
  }) => Effect.Effect<void>
  /** Serializes the current tree for the SSR page. The paint result crosses
   * as unknown (see the Paint RPC note) and is validated by the gateway. */
  readonly paint: () => Effect.Effect<{
    readonly root: number
    readonly gen: number
    readonly html: string
    readonly events: ReadonlyArray<unknown>
  }>
}

export class LiveViewClient extends Context.Service<
  LiveViewClient,
  { readonly at: (sessionId: string) => Effect.Effect<LiveViewHandle> }
>()("efxr/LiveViewClient") {}

// ---------------------------------------------------------------------------
// The layer.
// ---------------------------------------------------------------------------

/** Frames retained for reconnect replay. Each carries its sequence number. */
const JOURNAL_SIZE = 512

export const liveviewLayer = (options: {
  readonly component: Component.Any
  readonly props: unknown
  /** How long an entity with no requests stays resident. */
  readonly entityMaxIdleTime?: Duration.Input | undefined
  /** Services every session mount shares; see makeSession. */
  readonly layer?: Layer.Layer<any> | undefined
  /**
   * Maps a connection's claimed user to the root's props. The app owns its
   * prop shape, so the entity never names `me`: chat passes
   * `(user) => ({ me: user })`, the demo passes nothing.
   */
  readonly identify?: ((user: string) => unknown) | undefined
}) => {
  const idleTime = options.entityMaxIdleTime ?? Duration.minutes(2)
  // The cluster stack built first, so its services exist before Sharding
  // consumes them; the same layer value provided to both halves memoizes
  // one Sharding instance behind them.
  const cluster = Sharding.layer.pipe(
    Layer.provideMerge(Runners.layerNoop),
    Layer.provideMerge(MessageStorage.layerMemory),
    Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop]),
    Layer.provide(ShardingConfig.layer({ entityMaxIdleTime: idleTime }))
  )

  const entityHandlers = LiveView.toLayerQueue(
    Effect.gen(function* () {
      // The behaviour runs once per entity activation, and the mailbox
      // serializes dispatches. The session lives in the entity's own scope:
      // idling the entity out closes the mount.
      console.error("[inline] activated")
      const scope = yield* Effect.scope
      const session = yield* makeSession({
        component: options.component,
        props: options.props,
        ...(options.layer === undefined ? {} : { layer: options.layer })
      })
      yield* Effect.addFinalizer(() => session.close)

      const journal: Array<{ seq: number; frame: Frame }> = []
      let lastSeq = 0
      /** The current connection's frame queue; undefined until a Join. */
      let live: Queue.Queue<Frame, Cause.Done<void>> | undefined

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
          Queue.offerUnsafe(live, number({ type: "error", fatal: true }))
          Queue.endUnsafe(live)
        }
        live = undefined
      })

      return (queue, replier) =>
        Effect.gen(function* () {
          while (true) {
            const request = yield* Queue.take(queue)
            console.error("[behaviour] request:", request.tag)
            if (request.tag === "Join") {
              // One connection per session: the new Join replaces the old.
              // The old stream receives bye and ends; its gateway closes
              // the socket.
              if (live !== undefined) {
                Queue.offerUnsafe(
                  live,
                  number({ type: "bye", reason: "replaced" })
                )
                Queue.endUnsafe(live)
                live = undefined
              }
              const mailbox = yield* Queue.make<Frame, Cause.Done<void>>()
              // The transport validated the payload against the Rpc's
              // Schema; the union's members are narrowed by tag, but the
              // mapped payload type is not, so this crosses as a cast.
              const { gen, seq, user } = request.payload as {
                gen: number
                seq: number
                user?: string
              }
              const inJournal =
                seq > 0 && journal.length > 0 && journal[0]!.seq <= seq
              if (gen === session.generation()) {
                // The client's adopted DOM is current: live frames only.
              } else if (inJournal) {
                // The client missed a bounded range: replay after its seq.
                for (const entry of journal) {
                  if (entry.seq > seq) Queue.offerUnsafe(mailbox, entry.frame)
                }
              } else {
                // Fresh or too stale: reset and replay the whole tree, ids
                // intact. One ops frame carries the whole snapshot.
                const snapshot = session.host.snapshot()
                Queue.offerUnsafe(
                  mailbox,
                  number({ type: "reset", reason: "reconnect" })
                )
                Queue.offerUnsafe(
                  mailbox,
                  number({ type: "ops", ops: snapshot }) as Frame
                )
              }
              // The reply for a stream RPC: the bare queue. The entity's
              // streamHandler wraps it (Stream.fromQueue) and the server's
              // streamEffect drains it as chunks.
              live = mailbox
              yield* replier.succeed(request, mailbox)
              // Identity lands after the queue is live, so the props commit
              // reaches this connection instead of only the journal. The
              // session holds it across a crash restart.
              if (user !== undefined && options.identify !== undefined) {
                session.setProps(options.identify(user))
              }
            } else if (request.tag === "Paint") {
              // SSR: wait for the mount's first commit, then serialize once
              // the commit generation stops moving, capped at the budget.
              yield* Effect.promise(() => session.firstFrame)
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
                events: session.eventsTable()
              })
            } else if (request.tag === "Event") {
              const { target, event, payload } = request.payload as {
                target: number
                event: string
                payload: unknown
              }
              session.dispatch({ target, event, payload })
              yield* replier.succeed(request, void 0)
            }
          }
        })
    }),
    { maxIdleTime: idleTime }
  ).pipe(Layer.provide(cluster))

  const clientLayer = Layer.effect(
    LiveViewClient,
    Effect.gen(function* () {
      const sharding = yield* Sharding.Sharding
      const factory = yield* sharding.makeClient(LiveView)
      return LiveViewClient.of({
        at: (sessionId) =>
          Effect.gen(function* () {
            const client = factory(sessionId)
            return {
              join: (joinOptions) =>
                (
                  client as unknown as {
                    Join: (o: {
                      gen: number
                      seq: number
                      user?: string | undefined
                    }) => Stream.Stream<Frame, never>
                  }
                ).Join(joinOptions),
              event: (message) =>
                (
                  client as unknown as {
                    Event: (o: {
                      target: number
                      event: string
                      payload: unknown
                    }) => Effect.Effect<void>
                  }
                ).Event(message),
              paint: () =>
                (
                  client as unknown as {
                    Paint: (o: Record<never, never>) => Effect.Effect<unknown>
                  }
                ).Paint({}) as Effect.Effect<{
                  root: number
                  gen: number
                  html: string
                  events: ReadonlyArray<unknown>
                }>
            }
          })
      })
    })
  ).pipe(Layer.provide(cluster))

  return Layer.mergeAll(entityHandlers, clientLayer)
}
