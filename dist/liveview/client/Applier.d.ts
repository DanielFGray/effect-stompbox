/**
 * The LiveView client: a patch applier, not an Effect UI runtime. The client
 * never runs components — it maintains node-id → DOM-node state, applies the
 * server's Host ops to real DOM, and forwards DOM events to the server with
 * the target node id. Handlers never exist client-side; the server resolves
 * them (innermost handler wins) and answers with the next op batch.
 */
import type { Registry } from '../LiveMount.ts';
import type { MountEntry, Op } from '../Wire.ts';
/** What the SSR page embeds: the generation the markup was rendered at, and
 * the handler table the markup cannot carry. */
interface PageBootstrap {
    readonly session?: string | undefined;
    /** The name this page joins as; the server turns it into the root's props. */
    readonly user?: string | undefined;
    /** The server's container id: a matched hello discards the buffered `ready`. */
    readonly root: number;
    readonly gen: number;
    readonly events: ReadonlyArray<readonly [id: number, preventDefault: Readonly<Record<string, boolean>>]>;
    /** The live mount instances, started after adoption. */
    readonly mounts?: ReadonlyArray<MountEntry> | undefined;
    /** Commands recorded before this page connected, run after adoption. */
    readonly commands?: ReadonlyArray<Op> | undefined;
}
declare global {
    interface Window {
        __lv?: PageBootstrap;
    }
}
export declare class LiveClient {
    private readonly url;
    private readonly nodes;
    private readonly preventDefault;
    /** The event names each node listens for: repeated `events` ops must not
     * stack duplicates, or a browser sends one message per repeat. */
    private readonly listening;
    /** Local echo (spec 6.4). While an edit is unacknowledged, a server write of a
     * value the user already typed must not be applied: at any RTT above a few
     * milliseconds it rewinds the field and loses keystrokes. `?echo=0` turns it
     * off, so the difference can be measured. */
    private readonly echo;
    /** Reconnect state: the last sequence applied, and whether to keep trying.
     * The server resumes from `seq`, so the client must not resend a hello with
     * a stale sequence or the replay would duplicate ops. */
    private socket;
    private lastSeq;
    private stopped;
    private retries;
    private reconnectTimer;
    /** Events fired between first paint and an open socket. Dropping them would
     * make the page look interactive before it is, and lose the first click. */
    private readonly outbox;
    /** Per node and property, the values this client sent and has not seen
     * acknowledged. Keyed `${id}:${prop}` so `value` and `checked` never mix. */
    private readonly pending;
    /** Whether the page's markup has been mapped to ids. */
    private adopted;
    private readonly widgets;
    constructor(url: string, mounts: Registry);
    start(): void;
    /** Opens (or reopens) the socket. The session id lives in the URL, so a
     * reconnect lands on the same entity; `seq` tells it what was already seen. */
    private connect;
    /** Retries with a capped backoff. A replaced session (`bye`) or a fatal
     * error stops for good; a dropped socket does not. */
    private scheduleReconnect;
    /** A fresh tree: drop every id except the container, clear the container,
     * and rebuild from the ops that follow. */
    private resetTree;
    /** The session exceeded its restart budget; the socket closes next. */
    private showDead;
    private containerId;
    /** Adopts the server's first paint: map ids, rebuild text nodes, attach the
     * handlers the markup could not carry. */
    private adoptPage;
    /** Registers the client's own root element under the server's container id. */
    private adoptRoot;
    private apply;
    private applyOp;
    /** Attaches one listener per (node, event name). Called for the events op and
     * for adoption; `listening` makes a repeat a no-op. */
    private listen;
    private forward;
    /** Sends now, or queues for the next socket; false when the queue is full. */
    private send;
    /** Records an edit, so its echo is skipped when the server answers. */
    private rememberEdit;
    /** True when the write is the server acknowledging a value we already show.
     * Dropping the oldest entries up to the match keeps rapid keystrokes ordered:
     * an answer to an older keystroke is stale, not a correction. */
    private suppressEcho;
    /** Sets a property, keeping the caret where the user left it when the write
     * lands in the field they are typing in. */
    private writeProp;
}
export {};
