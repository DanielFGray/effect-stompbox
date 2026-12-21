/**
 * The render gateway: one Bun WebSocket per connection, translated to the
 * `LiveView` entity's RPCs (design: docs/liveview/entity-session.md).
 *
 *  - GET / → `Paint` → the SSR page embedding `__lv = {session, root, gen,
 *    events, user}`.
 *  - hello {gen, seq, user} → `Join` → the frame stream piped to the socket;
 *    the stream's end (a replacement's `bye`, or `error` after the budget)
 *    closes the socket.
 *  - event → `Event`.
 *
 * The session key rides the upgrade URL's `?session=` param (set by the
 * page's `__lv.session`); frames carry sequence numbers so a reconnecting
 * page replays the journal when the range is retained.
 *
 * The gateway is app-agnostic: it takes the component, mount-level services,
 * and an optional `presence` pair. A host that serves more than this protocol
 * passes a `route` that runs first and returns undefined to fall through.
 *
 * Bun only: it serves with `Bun.serve` and bundles the browser applier with
 * `Bun.build` once at startup.
 */
import { Context, Duration, Effect, Layer, Schema } from 'effect';
import type { Registry } from '../LiveMount.ts';
import type { LiveComponent } from './Session.ts';
export interface GatewayOptions {
    readonly port: number;
    /**
     * The component every session mounts. Provide its services with
     * `Component.provide`; a service it still needs is a type error here.
     */
    readonly component: LiveComponent;
    /** Its initial props; identity arrives later, over `hello`. */
    readonly props: unknown;
    /** Mount-level services every session shares, such as `Renderer.slowPhases`. */
    readonly layer?: Layer.Layer<never> | undefined;
    /** Maps a connection's user to the root's props; see liveviewLayer. */
    readonly identify?: ((user: string) => unknown) | undefined;
    /** How long a session with no requests stays resident. */
    readonly entityMaxIdleTime?: Duration.Input | undefined;
    /** Seconds an idle HTTP connection may live. SSE needs the ceiling (255);
     * the default 10 would drop a quiet subscription between heartbeats. */
    readonly idleTimeout?: number | undefined;
    /** The page's `<title>`. */
    readonly title: string;
    /** CSS for the page's `<style>`. */
    readonly styles?: string | undefined;
    /** The SSR page's claimed user. Without one the connection is anonymous. */
    readonly user?: ((request: Request, sessionKey: string) => string | undefined) | undefined;
    /** Tried before the gateway's own routes; undefined falls through. */
    readonly route?: ((request: Request) => Response | Promise<Response> | undefined) | undefined;
    /**
     * The mounts the component may use. The browser runs their bodies, so an
     * app that passes `mounts` also passes `client`.
     */
    readonly mounts?: Registry | undefined;
    /**
     * The path of the app's browser entry, bundled in place of the default one.
     * It calls `start({ mounts })` from `@danielfgray/stompbox/liveview/client`
     * with the same registry the server gets, so the browser has the bodies.
     */
    readonly client?: string | undefined;
    /** Presence by connection: `join` on hello, `leave` on close. */
    readonly presence?: {
        readonly join: (user: string) => Effect.Effect<void>;
        readonly leave: (user: string) => Effect.Effect<void>;
    } | undefined;
}
declare const ClientBundleFailed_base: Schema.Class<ClientBundleFailed, Schema.TaggedStruct<"ClientBundleFailed", {
    readonly cause: Schema.Defect;
}>, import("effect/Cause").YieldableError & {
    readonly brand: unique symbol;
}>;
/** `Bun.build` could not bundle the browser applier. */
export declare class ClientBundleFailed extends ClientBundleFailed_base {
}
declare const Gateway_base: Context.ServiceClass<Gateway, "@danielfgray/stompbox/liveview/Gateway", {
    readonly url: URL;
}>;
/**
 * A running LiveView server: the SSR page, the browser bundle and the
 * WebSocket. Run one with `Layer.launch(Gateway.layer(options))`; closing the
 * layer's scope stops the server and closes every session.
 */
export declare class Gateway extends Gateway_base {
    /** Serves `options.component` on `options.port` (0 picks a free port; read it from `url`). */
    static readonly layer: (options: GatewayOptions) => Layer.Layer<Gateway, ClientBundleFailed, never>;
}
export {};
