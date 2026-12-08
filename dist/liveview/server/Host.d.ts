/**
 * The server-side LiveView host: an implementation of `Renderer.Host` whose
 * nodes are a real tree of `LiveNode` records kept for the session's lifetime.
 *
 * Unlike Effect UI's internal serverHost (a no-op phantom that keeps nothing),
 * this host keeps the tree so that:
 *  - every node operation is recorded as a wire `Op` and drained at `commit`
 *    (the kernel's batch boundary), and
 *  - incoming client events can be resolved to the innermost node holding a
 *    handler, the way a browser host resolves them from `composedPath`.
 *
 * Handlers themselves never travel: the client sends `{target, event,
 * payload}` and the server calls the stored `dispatch` locally.
 *
 * Node ids are monotonic per session and never reused. The container is id 1
 * and never travels: the client adopts its own root element with the id the
 * `ready` frame names.
 */
import type { Context } from 'effect';
import { Renderer, View } from 'effect/ui';
import { Html } from 'effect/ui/html';
import type { Registry } from '../LiveMount.ts';
import type { Frame, Op } from '../Wire.ts';
import { type MountTable } from './Mounts.ts';
export interface LiveNode {
    readonly id: number;
    tag: string | undefined;
    text: string | undefined;
    attrs: Record<string, string | undefined>;
    props: Record<string, unknown>;
    children: Array<LiveNode>;
    parent: LiveNode | undefined;
    events: {
        readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>;
        readonly options: Readonly<Record<string, unknown>>;
        readonly dispatch: Renderer.Dispatch;
    } | undefined;
    /**
     * What the client needs to reconstruct this node's event wiring: recorded
     * at `setEvents` time so the snapshot derives the wire shape exactly once.
     */
    wireEvents?: {
        readonly eventOptions: Readonly<Record<string, unknown>>;
        readonly preventDefault: Readonly<Record<string, boolean>>;
    } | undefined;
}
export interface LiveHost {
    readonly host: Renderer.Host<LiveNode>;
    /** The root the mount places into; `roots` are its children. */
    readonly container: LiveNode;
    /** The full tree below the container, root first. */
    readonly roots: ReadonlyArray<LiveNode>;
    /** Commit generation: the number of flushes emitted so far. */
    readonly generation: () => number;
    /**
     * The current tree as replayable ops with the existing ids: create/attrs/
     * props/events per node, then its insert, then the children. A client that
     * adopted the SSR DOM by id applies these after `reset` (skipping creates
     * and inserts for ids it already mapped), so ids must not reset.
     */
    readonly snapshot: () => ReadonlyArray<Op>;
    /** `[node id, preventDefault record]` for every node with event wiring. */
    readonly eventsTable: () => ReadonlyArray<readonly [number, Readonly<Record<string, boolean>>]>;
    /**
     * Drops the current tree's node ids (the container and the id counter
     * stay): a late event from a dead tree must resolve to nothing, not to a
     * new node holding an old id. Used when the session restarts the mount.
     */
    readonly dropTree: () => void;
    /** Resolves a client event: innermost handler wins, like composedPath. */
    readonly dispatchAt: (targetId: number, event: string, payload: unknown) => boolean;
    /** The live mount instances: results from the browser, and `__lv.mounts`. */
    readonly mounts: Pick<MountTable, 'result' | 'entries'>;
    /** `Html.Host` for this tree: the commands a client can perform become ops. */
    readonly htmlHost: Context.Service.Shape<typeof Html.Host>;
    /**
     * Takes the commands recorded since the last take, before the session's
     * first connection. A command is an act, not state, so no snapshot replays
     * it: the page runs the ones it takes, and the first Join the rest.
     */
    readonly takeEarlyCommands: () => ReadonlyArray<Op>;
    /**
     * Takes the rest and stops keeping them, at the first connection: from
     * then on, frames carry every command.
     */
    readonly endEarlyCommands: () => ReadonlyArray<Op>;
}
/** The host emits frames without their sequence number: the entity
 * behaviour numbers them into the journal and the live queue. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type UnsequencedFrame = DistributiveOmit<Frame, 'seq'>;
export declare const makeLiveHost: (emit: (frame: UnsequencedFrame) => void, registry?: Registry) => LiveHost;
export {};
