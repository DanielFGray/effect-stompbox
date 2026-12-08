/**
 * The server side of liveview mounts (docs/liveview/client-hooks.md §4, §5):
 * the stand-in Effect UI runs in place of each mount body, the args and acks
 * each commit sends, and the routing of results arriving from the browser.
 *
 * The body never runs here. The stand-in tells the client to start it, feeds
 * results the client sends back into the component, and tells the client
 * when the mount ends.
 */
import { Effect } from 'effect';
import type { Renderer } from 'effect/ui';
import type { Registry } from '../LiveMount.ts';
import type { MountEntry, Op } from '../Wire.ts';
import type { LiveNode } from './Host.ts';
export interface MountTable {
    /** `Renderer.Host.runsMounts`: the stand-in for one mount instance. */
    readonly runsMounts: (mount: Renderer.HostMount<LiveNode>, send: (result: unknown) => Effect.Effect<void>) => Effect.Effect<void>;
    /** Called at the end of each render: records `mountArgs` for changed args
     * and `mountAck` for results applied since the last ack. */
    readonly commit: () => void;
    /** Routes a result from the browser to its instance. */
    readonly result: (mid: number, seq: number, raw: unknown) => ResultRouting;
    /** The `mount` ops for the instances on `node`, for the reconnect snapshot. */
    readonly mountOps: (node: LiveNode) => ReadonlyArray<Op>;
    /** Every live instance, for the SSR page's `__lv.mounts`. */
    readonly entries: () => ReadonlyArray<MountEntry>;
}
/** What became of a result from the browser. */
export type ResultRouting = 'queued'
/** No live instance has this id: it ended before the result arrived. */
 | 'no-instance'
/** The instance already received a result with this `seq` or a later one. */
 | 'stale';
export declare const makeMountTable: (options: {
    readonly registry: Registry;
    readonly record: (op: Op) => void;
    /** Sends what was recorded outside a render in a frame of its own. */
    readonly flushSoon: () => void;
}) => MountTable;
