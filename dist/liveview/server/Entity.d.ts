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
import * as Sharding from 'effect/cluster/Sharding';
import { Rpc } from 'effect/rpc';
import type { Registry } from '../LiveMount.ts';
import { type LiveComponent } from './Session.ts';
export declare const FrameSchema: Schema.Union<readonly [Schema.Struct<{
    readonly type: Schema.Literal<"ops">;
    readonly seq: Schema.Int;
    readonly ops: Schema.$Array<Schema.Unknown>;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"ready">;
    readonly seq: Schema.Int;
    readonly root: Schema.Int;
    readonly gen: Schema.Int;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"reset">;
    readonly seq: Schema.Int;
    readonly reason: Schema.Literals<readonly ["crashed", "reconnect"]>;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"error">;
    readonly seq: Schema.Int;
    readonly fatal: Schema.Literal<true>;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"bye">;
    readonly seq: Schema.Int;
    readonly reason: Schema.Literals<readonly ["replaced"]>;
}>]>;
export declare const LiveView: Entity.Entity<"LiveView", Rpc.Rpc<"Event", Schema.Struct<{
    target: Schema.Int;
    event: Schema.String;
    payload: Schema.Unknown;
}>, Schema.Void, Schema.Never, never, never> | Rpc.Rpc<"Join", Schema.Struct<{
    gen: Schema.Int;
    seq: Schema.Int;
    /** The connection's claimed identity, if it has one. */
    user: Schema.optional<Schema.String>;
}>, import("effect/rpc/RpcSchema").Stream<Schema.Union<readonly [Schema.Struct<{
    readonly type: Schema.Literal<"ops">;
    readonly seq: Schema.Int;
    readonly ops: Schema.$Array<Schema.Unknown>;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"ready">;
    readonly seq: Schema.Int;
    readonly root: Schema.Int;
    readonly gen: Schema.Int;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"reset">;
    readonly seq: Schema.Int;
    readonly reason: Schema.Literals<readonly ["crashed", "reconnect"]>;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"error">;
    readonly seq: Schema.Int;
    readonly fatal: Schema.Literal<true>;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"bye">;
    readonly seq: Schema.Int;
    readonly reason: Schema.Literals<readonly ["replaced"]>;
}>]>, Schema.Never>, Schema.Never, never, never> | Rpc.Rpc<"Paint", Schema.Struct<{}>, Schema.Struct<{
    readonly root: Schema.Int;
    readonly gen: Schema.Int;
    readonly html: Schema.String;
    /** `[node id, preventDefault by event]` for the page's `__lv.events`. */
    readonly events: Schema.$Array<Schema.Tuple<readonly [Schema.Int, Schema.$Record<Schema.String, Schema.Boolean>]>>;
    /** `[mid, node id, name, args, seq]` for the page's `__lv.mounts`. */
    readonly mounts: Schema.$Array<Schema.Tuple<readonly [Schema.Int, Schema.Int, Schema.String, Schema.Unknown, Schema.Int]>>;
    /** Commands recorded before any connection, for `__lv.commands`. */
    readonly commands: Schema.$Array<Schema.Unknown>;
}>, Schema.Never, never, never> | Rpc.Rpc<"Result", Schema.Struct<{
    mid: Schema.Int;
    seq: Schema.Int;
    result: Schema.Unknown;
}>, Schema.Void, Schema.Never, never, never>>;
/** A frame as the RPC transport carries it; the gateway sends it as JSON. */
export type LiveFrame = typeof FrameSchema.Type;
declare const LiveViewClient_base: Context.ServiceClass<LiveViewClient, "@danielfgray/stompbox/liveview/LiveViewClient", {
    at: (sessionId: string) => {
        join: <const AsQueue extends boolean = false, const Discard = false>(input: {
            readonly gen: number;
            readonly seq: number;
            readonly user?: string | undefined;
        }, options?: {
            readonly asQueue?: AsQueue | undefined;
            readonly streamBufferSize?: number | undefined;
            readonly headers?: import("effect/http/Headers").Input | undefined;
            readonly context?: Context.Context<never> | undefined;
        } | undefined) => AsQueue extends true ? Effect.Effect<Queue.Dequeue<{
            readonly type: "ops";
            readonly seq: number;
            readonly ops: readonly unknown[];
        } | {
            readonly type: "ready";
            readonly seq: number;
            readonly root: number;
            readonly gen: number;
        } | {
            readonly type: "reset";
            readonly seq: number;
            readonly reason: "crashed" | "reconnect";
        } | {
            readonly type: "error";
            readonly seq: number;
            readonly fatal: true;
        } | {
            readonly type: "bye";
            readonly seq: number;
            readonly reason: "replaced";
        }, import("effect/cluster/ClusterError").AlreadyProcessingMessage | Cause.Done<void> | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError>, never, import("effect/Scope").Scope> : Stream.Stream<{
            readonly type: "ops";
            readonly seq: number;
            readonly ops: readonly unknown[];
        } | {
            readonly type: "ready";
            readonly seq: number;
            readonly root: number;
            readonly gen: number;
        } | {
            readonly type: "reset";
            readonly seq: number;
            readonly reason: "crashed" | "reconnect";
        } | {
            readonly type: "error";
            readonly seq: number;
            readonly fatal: true;
        } | {
            readonly type: "bye";
            readonly seq: number;
            readonly reason: "replaced";
        }, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError, never>;
        event: <const AsQueue extends boolean = false, const Discard = false>(input: {
            readonly target: number;
            readonly event: string;
            readonly payload: unknown;
        }, options?: {
            readonly headers?: import("effect/http/Headers").Input | undefined;
            readonly context?: Context.Context<never> | undefined;
            readonly discard?: Discard | undefined;
        } | undefined) => Effect.Effect<Discard extends true ? void : void, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError | (Discard extends true ? never : never), never>;
        result: <const AsQueue extends boolean = false, const Discard = false>(input: {
            readonly mid: number;
            readonly seq: number;
            readonly result: unknown;
        }, options?: {
            readonly headers?: import("effect/http/Headers").Input | undefined;
            readonly context?: Context.Context<never> | undefined;
            readonly discard?: Discard | undefined;
        } | undefined) => Effect.Effect<Discard extends true ? void : void, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError | (Discard extends true ? never : never), never>;
        paint: Effect.Effect<{
            readonly root: number;
            readonly gen: number;
            readonly html: string;
            readonly events: readonly (readonly [number, {
                readonly [x: string]: boolean;
            }])[];
            readonly mounts: readonly (readonly [number, number, string, unknown, number])[];
            readonly commands: readonly unknown[];
        }, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError, never>;
    };
}> & {
    readonly make: Effect.Effect<{
        at: (sessionId: string) => {
            join: <const AsQueue extends boolean = false, const Discard = false>(input: {
                readonly gen: number;
                readonly seq: number;
                readonly user?: string | undefined;
            }, options?: {
                readonly asQueue?: AsQueue | undefined;
                readonly streamBufferSize?: number | undefined;
                readonly headers?: import("effect/http/Headers").Input | undefined;
                readonly context?: Context.Context<never> | undefined;
            } | undefined) => AsQueue extends true ? Effect.Effect<Queue.Dequeue<{
                readonly type: "ops";
                readonly seq: number;
                readonly ops: readonly unknown[];
            } | {
                readonly type: "ready";
                readonly seq: number;
                readonly root: number;
                readonly gen: number;
            } | {
                readonly type: "reset";
                readonly seq: number;
                readonly reason: "crashed" | "reconnect";
            } | {
                readonly type: "error";
                readonly seq: number;
                readonly fatal: true;
            } | {
                readonly type: "bye";
                readonly seq: number;
                readonly reason: "replaced";
            }, import("effect/cluster/ClusterError").AlreadyProcessingMessage | Cause.Done<void> | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError>, never, import("effect/Scope").Scope> : Stream.Stream<{
                readonly type: "ops";
                readonly seq: number;
                readonly ops: readonly unknown[];
            } | {
                readonly type: "ready";
                readonly seq: number;
                readonly root: number;
                readonly gen: number;
            } | {
                readonly type: "reset";
                readonly seq: number;
                readonly reason: "crashed" | "reconnect";
            } | {
                readonly type: "error";
                readonly seq: number;
                readonly fatal: true;
            } | {
                readonly type: "bye";
                readonly seq: number;
                readonly reason: "replaced";
            }, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError, never>;
            event: <const AsQueue extends boolean = false, const Discard = false>(input: {
                readonly target: number;
                readonly event: string;
                readonly payload: unknown;
            }, options?: {
                readonly headers?: import("effect/http/Headers").Input | undefined;
                readonly context?: Context.Context<never> | undefined;
                readonly discard?: Discard | undefined;
            } | undefined) => Effect.Effect<Discard extends true ? void : void, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError | (Discard extends true ? never : never), never>;
            result: <const AsQueue extends boolean = false, const Discard = false>(input: {
                readonly mid: number;
                readonly seq: number;
                readonly result: unknown;
            }, options?: {
                readonly headers?: import("effect/http/Headers").Input | undefined;
                readonly context?: Context.Context<never> | undefined;
                readonly discard?: Discard | undefined;
            } | undefined) => Effect.Effect<Discard extends true ? void : void, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError | (Discard extends true ? never : never), never>;
            paint: Effect.Effect<{
                readonly root: number;
                readonly gen: number;
                readonly html: string;
                readonly events: readonly (readonly [number, {
                    readonly [x: string]: boolean;
                }])[];
                readonly mounts: readonly (readonly [number, number, string, unknown, number])[];
                readonly commands: readonly unknown[];
            }, import("effect/cluster/ClusterError").AlreadyProcessingMessage | import("effect/cluster/ClusterError").EntityNotAssignedToRunner | import("effect/cluster/ClusterError").MailboxFull | import("effect/cluster/ClusterError").PersistenceError, never>;
        };
    }, never, Sharding.Sharding>;
};
/**
 * Addresses one session's entity: `join` streams frames for one connection
 * (ending after a replacement's `bye`), `event` forwards one browser event
 * (serialized per entity by the mailbox), and `paint` serializes the current
 * tree for the SSR page.
 */
export declare class LiveViewClient extends LiveViewClient_base {
}
export type LiveViewHandle = ReturnType<LiveViewClient['Service']['at']>;
export declare const liveviewLayer: (options: {
    readonly component: LiveComponent;
    readonly props: unknown;
    /** How long an entity with no requests stays resident. */
    readonly entityMaxIdleTime?: Duration.Input | undefined;
    /** Mount-level services every session shares; see makeSession. */
    readonly layer?: Layer.Layer<never> | undefined;
    /**
     * Maps a connection's claimed user to the root's props. The app owns its
     * prop shape, so the entity names none of its fields: an app
     * whose root takes `me` passes `(user) => ({ me: user })`.
     */
    readonly identify?: ((user: string) => unknown) | undefined;
    /** The mounts the component may use; see makeSession. */
    readonly mounts?: Registry | undefined;
}) => Layer.Layer<LiveViewClient, never, never>;
export {};
