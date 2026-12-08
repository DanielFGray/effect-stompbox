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
import { Cause, Context, Duration, Effect, Layer, Queue, Schema, Stream } from 'effect';
import * as Entity from 'effect/cluster/Entity';
import * as MessageStorage from 'effect/cluster/MessageStorage';
import * as RunnerHealth from 'effect/cluster/RunnerHealth';
import * as Runners from 'effect/cluster/Runners';
import * as RunnerStorage from 'effect/cluster/RunnerStorage';
import * as Sharding from 'effect/cluster/Sharding';
import * as ShardingConfig from 'effect/cluster/ShardingConfig';
import { Rpc } from 'effect/rpc';
import { serializeChildren } from './Serialize.js';
import { makeSession } from './Session.js';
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
]);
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
            events: Schema.Array(Schema.Tuple([Schema.Int, Schema.Record(Schema.String, Schema.Boolean)])),
            /** `[mid, node id, name, args, seq]` for the page's `__lv.mounts`. */
            mounts: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int, Schema.String, Schema.Unknown, Schema.Int])),
            /** Commands recorded before any connection, for `__lv.commands`. */
            commands: Schema.Array(Schema.Unknown),
        }),
    }),
]);
/**
 * Addresses one session's entity: `join` streams frames for one connection
 * (ending after a replacement's `bye`), `event` forwards one browser event
 * (serialized per entity by the mailbox), and `paint` serializes the current
 * tree for the SSR page.
 */
export class LiveViewClient extends Context.Service()('@danielfgray/stompbox/liveview/LiveViewClient', {
    make: Effect.gen(function* () {
        const sharding = yield* Sharding.Sharding;
        const factory = yield* sharding.makeClient(LiveView);
        return {
            at: (sessionId) => {
                const client = factory(sessionId);
                return {
                    join: client.Join,
                    event: client.Event,
                    result: client.Result,
                    paint: client.Paint({}),
                };
            },
        };
    }),
}) {
}
// ---------------------------------------------------------------------------
// The layer.
// ---------------------------------------------------------------------------
/** Frames retained for reconnect replay. Each carries its sequence number. */
const JOURNAL_SIZE = 512;
export const liveviewLayer = (options) => {
    const idleTime = options.entityMaxIdleTime ?? Duration.minutes(2);
    // The cluster stack built first, so its services exist before Sharding
    // consumes them; the same layer value provided to both halves memoizes
    // one Sharding instance behind them.
    const cluster = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provideMerge(MessageStorage.layerMemory), Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop]), Layer.provide(ShardingConfig.layer({ entityMaxIdleTime: idleTime })));
    const entityHandlers = LiveView.toLayerQueue(Effect.gen(function* () {
        // The behaviour runs once per entity activation, and the mailbox
        // serializes dispatches. The session lives in the entity's own scope:
        // idling the entity out closes the mount.
        const session = yield* makeSession({
            component: options.component,
            props: options.props,
            layer: options.layer,
            mounts: options.mounts,
        });
        yield* Effect.addFinalizer(() => session.close);
        const journal = [];
        let lastSeq = 0;
        /** The current connection's frame queue; undefined until a Join. */
        let live;
        const number = (frame) => ({ ...frame, seq: ++lastSeq });
        session.setOnFrame((frame) => {
            const numbered = number(frame);
            journal.push({ seq: numbered.seq, frame: numbered });
            if (journal.length > JOURNAL_SIZE)
                journal.shift();
            if (live !== undefined)
                Queue.offerUnsafe(live, numbered);
        });
        session.setOnFatal(() => {
            if (live !== undefined) {
                Queue.offerUnsafe(live, number({ type: 'error', fatal: true }));
                Queue.endUnsafe(live);
            }
            live = undefined;
        });
        return (queue, replier) => Effect.gen(function* () {
            while (true) {
                const request = yield* Queue.take(queue);
                if (request.tag === 'Join') {
                    // One connection per session: the new Join replaces the old.
                    // The old stream receives bye and ends; its gateway closes
                    // the socket.
                    if (live !== undefined) {
                        Queue.offerUnsafe(live, number({ type: 'bye', reason: 'replaced' }));
                        Queue.endUnsafe(live);
                        live = undefined;
                    }
                    const mailbox = yield* Queue.make();
                    // The transport validated the payload against the Rpc's
                    // Schema; the union's members are narrowed by tag, but the
                    // mapped payload type is not, so this crosses as a cast.
                    const { gen, seq, user } = request.payload;
                    const inJournal = seq > 0 && journal.length > 0 && journal[0].seq <= seq;
                    if (gen === session.generation()) {
                        // The client's adopted DOM is current: live frames only.
                    }
                    else if (inJournal) {
                        // The client missed a bounded range: replay after its seq.
                        for (const entry of journal) {
                            if (entry.seq > seq)
                                Queue.offerUnsafe(mailbox, entry.frame);
                        }
                    }
                    else {
                        // Fresh or too stale: reset and replay the whole tree, ids
                        // intact. One ops frame carries the whole snapshot.
                        const snapshot = session.host.snapshot();
                        Queue.offerUnsafe(mailbox, number({ type: 'reset', reason: 'reconnect' }));
                        Queue.offerUnsafe(mailbox, number({ type: 'ops', ops: snapshot }));
                    }
                    // Commands from before any connection that no Paint took: all
                    // of them with no page, those after the page's render with one.
                    const early = session.host.endEarlyCommands();
                    if (early.length > 0) {
                        Queue.offerUnsafe(mailbox, number({ type: 'ops', ops: early }));
                    }
                    live = mailbox;
                    yield* replier.succeed(request, Stream.fromQueue(mailbox));
                    // Identity lands after the queue is live, so the props commit
                    // reaches this connection instead of only the journal. The
                    // session holds it across a crash restart.
                    if (user !== undefined && options.identify !== undefined) {
                        session.setProps(options.identify(user));
                    }
                }
                else if (request.tag === 'Paint') {
                    // SSR: wait for the mount's first commit, then serialize once
                    // the commit generation stops moving, capped at the budget.
                    yield* Effect.promise(() => session.firstFrame);
                    yield* Effect.promise(async () => {
                        const budget = Date.now() + 150;
                        let last = session.generation();
                        while (Date.now() < budget) {
                            await new Promise((resolve) => setTimeout(resolve, 10));
                            const current = session.generation();
                            if (current === last)
                                return;
                            last = current;
                        }
                    });
                    yield* replier.succeed(request, {
                        root: session.host.container.id,
                        gen: session.generation(),
                        html: serializeChildren(session.roots()),
                        events: session.eventsTable(),
                        mounts: session.host.mounts.entries(),
                        commands: session.host.takeEarlyCommands(),
                    });
                }
                else if (request.tag === 'Event') {
                    const { target, event, payload } = request.payload;
                    session.dispatch({ target, event, payload });
                    yield* replier.succeed(request, void 0);
                }
                else if (request.tag === 'Result') {
                    const { mid, seq, result } = request.payload;
                    session.result({ mid, seq, result });
                    yield* replier.succeed(request, void 0);
                }
            }
        });
    }), { maxIdleTime: idleTime }).pipe(Layer.provide(cluster));
    const clientLayer = Layer.effect(LiveViewClient, LiveViewClient.make).pipe(Layer.provide(cluster));
    return Layer.mergeAll(entityHandlers, clientLayer);
};
