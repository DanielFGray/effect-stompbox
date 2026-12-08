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
/** Client-to-server messages. */
export const WireMessage = Schema.Union([
    Schema.Struct({
        type: Schema.Literal('hello'),
        /**
         * The page's commit generation at serialization (`window.__lv.gen`,
         * 0 without SSR). The session compares it with its own generation:
         * equal means the adopted DOM is current and nothing is sent;
         * different means the page is stale.
         */
        gen: Schema.Int,
        /**
         * The last frame sequence the client applied, for the entity-owned
         * journal replay on reconnect (0: nothing seen).
         */
        seq: Schema.Int,
        /**
         * The display name this connection claims, from the SSR page's
         * `__lv.user`. The session turns it into the root's props, so a durable
         * session can be viewed by whoever connects. Not authentication.
         */
        user: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({
        type: Schema.Literal('event'),
        /** The node the DOM event fired on, as assigned by the server. */
        target: Schema.Int,
        event: Schema.String,
        /** Decoded per event family at the dispatch edge. */
        payload: Schema.Unknown,
    }),
    Schema.Struct({
        type: Schema.Literal('mountResult'),
        /** The mount instance, as its `mount` op named it. */
        mid: Schema.Int,
        /** Counts the instance's results; see docs/liveview/client-hooks.md §5. */
        seq: Schema.Int,
        /** Decoded with the mount's result Schema by the session. */
        result: Schema.Unknown,
    }),
]);
