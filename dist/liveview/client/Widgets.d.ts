import type { Registry } from '../LiveMount.ts';
import type { Op } from '../Wire.ts';
/** A result on its way to the server. */
export interface MountResultMessage {
    readonly type: 'mountResult';
    readonly mid: number;
    readonly seq: number;
    readonly result: unknown;
}
export type MountOp = Extract<Op, {
    readonly op: 'mount' | 'mountArgs' | 'mountAck' | 'unmount';
}>;
export declare const isMountOp: (op: Op) => op is MountOp;
export declare class Widgets<N> {
    private readonly registry;
    /** Sends or queues a result; false when it was dropped. */
    private readonly post;
    private readonly warn;
    private readonly running;
    /**
     * The last `seq` posted per instance. It outlives a widget stopped by a
     * reset: results queued while the socket was down reach the server after
     * the snapshot that restarts the widget, so the restarted widget continues
     * from here, not from the snapshot's `seq`. An `unmount` ends the instance.
     */
    private readonly lastPosted;
    constructor(registry: Registry, 
    /** Sends or queues a result; false when it was dropped. */
    post: (message: MountResultMessage) => boolean, warn: (message: string, cause?: unknown) => void);
    /** Applies one mount op; `nodeOf` finds the node a `mount` op names. */
    apply(op: MountOp, nodeOf: (id: number) => N | undefined): void;
    /** Stops the widgets on these nodes: they left the page. */
    stopOn(ids: ReadonlyArray<number>): void;
    stopAll(): void;
    /**
     * The socket closed. A result in flight on it may never arrive, so waiting
     * for its ack would hold the server's changes until the user acts again:
     * wait only for what the server confirmed, and deliver what was held.
     * `posted` keeps counting, so no later result reuses a `seq`.
     */
    disconnected(): void;
    private start;
    private stop;
}
