/**
 * The LiveView wire protocol: ops flow server-to-client, events flow
 * client-to-server.
 *
 * Server-to-client frames are plain TS types: the server builds them and the
 * client trusts its server. Client-to-server messages come from an untrusted
 * browser, so `WireMessage` is a Schema the gateway decodes at the socket; the
 * event payload inside it is decoded again per event family at the dispatch
 * edge (`server/Payload.ts`). See docs/liveview/wire-protocol.md.
 *
 * Ops mirror the subset of `Renderer.Host` methods the kernel calls during a
 * flush. The kernel drains ops at the host's `commit` hook, so one frame
 * carries one batch of Host operations.
 *
 * Mount ops start, feed and stop a `LiveMount` body in the browser; its
 * results come back as `mountResult`. `seq` on a result and `ack` on
 * `mountArgs`/`mountAck` keep args rendered from an older result from
 * overwriting newer input. See docs/liveview/client-hooks.md.
 */
import { Schema } from 'effect';
/** JSON-safe values only: the wire cannot carry functions or cycles. */
export type Json = string | number | boolean | null | undefined | ReadonlyArray<Json> | {
    readonly [key: string]: Json;
};
export type Op = {
    readonly op: 'create';
    readonly id: number;
    readonly tag: string;
} | {
    readonly op: 'createText';
    readonly id: number;
    readonly text: string;
} | {
    readonly op: 'setText';
    readonly id: number;
    readonly text: string;
} | {
    readonly op: 'setAttr';
    readonly id: number;
    readonly name: string;
    /** `null` removes the attribute. */
    readonly value: string | null;
} | {
    readonly op: 'setProp';
    readonly id: number;
    readonly name: string;
    readonly value: Json;
} | {
    readonly op: 'insert';
    readonly parent: number;
    readonly id: number;
    /** Insert before this node id, or append when `null`. */
    readonly before: number | null;
} | {
    readonly op: 'remove';
    readonly id: number;
} | {
    readonly op: 'events';
    readonly id: number;
    /** The element's event options verbatim (JSON-safe subset). */
    readonly eventOptions: Readonly<Record<string, unknown>>;
    /** Keys are the event names the client listens for; the value is
     * whether the client must preventDefault before forwarding. */
    readonly preventDefault: Readonly<Record<string, boolean>>;
}
/** Start the named mount body on node `id`; it numbers its results from
 * `seq + 1`. `mid` names this mount instance in every later op. */
 | {
    readonly op: 'mount';
    readonly mid: number;
    readonly id: number;
    readonly name: string;
    /** Encoded through the mount's args Schema. */
    readonly args: Json;
    readonly seq: number;
}
/** A render changed the instance's args; `ack` is the last result the
 * server had applied when it rendered them. */
 | {
    readonly op: 'mountArgs';
    readonly mid: number;
    readonly ack: number;
    readonly args: Json;
}
/** The server applied results up to `ack` and the args did not change. */
 | {
    readonly op: 'mountAck';
    readonly mid: number;
    readonly ack: number;
} | {
    readonly op: 'unmount';
    readonly mid: number;
}
/** An element command whose call returns nothing. */
 | {
    readonly op: 'command';
    readonly id: number;
    readonly name: Command;
    readonly options: Json;
};
/** The `Html.Host` members a remote client can perform: they return nothing. */
export type Command = 'focus' | 'blur' | 'scrollIntoView' | 'select';
/** `[mid, node id, name, encoded args, seq]`: a live mount instance, as the
 * SSR page lists it for the client to start after adoption. */
export type MountEntry = readonly [
    mid: number,
    id: number,
    name: string,
    args: Json,
    seq: number
];
export type Frame = {
    readonly type: 'ops';
    readonly seq: number;
    readonly ops: ReadonlyArray<Op>;
}
/**
 * The session mounted; ops frames follow. `root` names the container id:
 * the client adopts its own root element with that id. The container node
 * itself never travels. `gen` is the server's commit generation when the
 * ready frame was emitted (0: no commit yet).
 */
 | {
    readonly type: 'ready';
    readonly seq: number;
    readonly root: number;
    readonly gen: number;
}
/**
 * The previous tree is dead and has been replaced: the client must drop
 * its node map, clear the container, and rebuild from the ops that follow.
 * Node ids never reset — a late event from the dead tree must resolve to
 * nothing, not to a new node holding an old id.
 */
 | {
    readonly type: 'reset';
    readonly seq: number;
    readonly reason: 'crashed' | 'reconnect';
}
/**
 * The session exceeded its restart budget; the socket closes next. The
 * client should show a dead-session message.
 */
 | {
    readonly type: 'error';
    readonly seq: number;
    readonly fatal: true;
}
/**
 * This connection was replaced by a newer one on the same session; the
 * stream ends after this frame.
 */
 | {
    readonly type: 'bye';
    readonly seq: number;
    readonly reason: 'replaced';
};
/** Client-to-server messages. */
export declare const WireMessage: Schema.Union<readonly [Schema.Struct<{
    readonly type: Schema.Literal<"hello">;
    /**
     * The page's commit generation at serialization (`window.__lv.gen`,
     * 0 without SSR). The session compares it with its own generation:
     * equal means the adopted DOM is current and nothing is sent;
     * different means the page is stale.
     */
    readonly gen: Schema.Int;
    /**
     * The last frame sequence the client applied, for the entity-owned
     * journal replay on reconnect (0: nothing seen).
     */
    readonly seq: Schema.Int;
    /**
     * The display name this connection claims, from the SSR page's
     * `__lv.user`. The session turns it into the root's props, so a durable
     * session can be viewed by whoever connects. Not authentication.
     */
    readonly user: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"event">;
    /** The node the DOM event fired on, as assigned by the server. */
    readonly target: Schema.Int;
    readonly event: Schema.String;
    /** Decoded per event family at the dispatch edge. */
    readonly payload: Schema.Unknown;
}>, Schema.Struct<{
    readonly type: Schema.Literal<"mountResult">;
    /** The mount instance, as its `mount` op named it. */
    readonly mid: Schema.Int;
    /** Counts the instance's results; see docs/liveview/client-hooks.md §5. */
    readonly seq: Schema.Int;
    /** Decoded with the mount's result Schema by the session. */
    readonly result: Schema.Unknown;
}>]>;
export type WireMessage = typeof WireMessage.Type;
