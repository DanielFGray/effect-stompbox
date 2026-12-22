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
import { Array, Context, Duration, Effect, Fiber, Layer, Match, Option, Schema, Stream, } from 'effect';
import { WireMessage } from '../Wire.js';
import { LiveViewClient, liveviewLayer } from './Entity.js';
/** `Bun.build` could not bundle the browser applier. */
export class ClientBundleFailed extends Schema.TaggedError()('ClientBundleFailed', {
    cause: Schema.Defect(),
}) {
}
/**
 * A running LiveView server: the SSR page, the browser bundle and the
 * WebSocket. Run one with `Layer.launch(Gateway.layer(options))`; closing the
 * layer's scope stops the server and closes every session.
 */
export class Gateway extends Context.Service()('@danielfgray/stompbox/liveview/Gateway') {
    /** Serves `options.component` on `options.port` (0 picks a free port; read it from `url`). */
    static layer = (options) => Layer.effect(this, serve(options)).pipe(Layer.provide(liveviewLayer({
        component: options.component,
        props: options.props,
        identify: options.identify,
        entityMaxIdleTime: options.entityMaxIdleTime,
        layer: options.layer,
        mounts: options.mounts,
    })));
}
const serve = (options) => Effect.gen(function* () {
    const client = yield* LiveViewClient;
    // Bun's callbacks run outside any fiber; they run their effects with the
    // gateway's services.
    const context = yield* Effect.context();
    const runFork = Effect.runForkWith(context);
    const runPromise = Effect.runPromiseWith(context);
    // Built once at startup: per-request Bun.build is a CPU cost and a
    // failure point on the hot path.
    const build = yield* Effect.tryPromise({
        try: () => Bun.build({
            entrypoints: [options.client ?? clientEntry],
            target: 'browser',
            format: 'esm',
        }),
        catch: (cause) => new ClientBundleFailed({ cause }),
    });
    const clientBundle = yield* Effect.fromOption(Array.head(build.outputs), () => new ClientBundleFailed({ cause: build.logs }));
    /** Per-connection state: the claimed handle, and the user it joined as. */
    const connections = new Map();
    const users = new Map();
    /** The fiber draining each socket's Join stream. A closed socket must
     * interrupt it: an un-interrupted stream keeps the RPC active, so the
     * entity never goes idle and its mount Scope never closes. */
    const joinFibers = new Map();
    const joined = (socket, user) => {
        users.set(socket, user);
        if (options.presence !== undefined)
            runFork(options.presence.join(user));
    };
    const left = (socket) => {
        const user = users.get(socket);
        users.delete(socket);
        if (user !== undefined && options.presence !== undefined) {
            runFork(options.presence.leave(user));
        }
    };
    const send = (socket, frame) => {
        // Bun drops a frame and returns 0 when the socket's buffer is full; a
        // silent loss would look like a protocol bug.
        if (socket.send(JSON.stringify(frame)) === 0) {
            runFork(Effect.logError('dropped a frame: socket backpressure'));
        }
    };
    const connect = (socket, join) => {
        const handle = client.at(socket.data.sessionKey ?? crypto.randomUUID());
        connections.set(socket, handle);
        const fiber = runFork(
        // The stream ends when this connection is replaced (a `bye` frame
        // precedes it) or the session errors past its budget.
        Stream.runForEach(handle.join(join), (frame) => Effect.sync(() => send(socket, frame))).pipe(Effect.andThen(Effect.sync(() => socket.close(1000, 'stream ended'))), Effect.catchCause((cause) => Effect.logError('join stream failed', cause).pipe(Effect.andThen(Effect.sync(() => socket.close(1011, 'session failed')))))));
        joinFibers.set(socket, fiber);
        fiber.addObserver(() => joinFibers.delete(socket));
    };
    const page = (sessionKey, user) => Effect.gen(function* () {
        const painted = yield* client.at(sessionKey).paint;
        // `user` comes from the request; escaping `<` keeps a claimed name
        // such as `</script>` from closing the script element.
        const lv = JSON.stringify({
            session: sessionKey,
            root: painted.root,
            gen: painted.gen,
            events: painted.events,
            mounts: painted.mounts,
            commands: painted.commands,
            user,
        }).replaceAll('<', '\\u003c');
        return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${options.title}</title>
    ${options.styles === undefined ? '' : `<style>${options.styles}</style>`}
  </head>
  <body>
    <div id="app">${painted.html}</div>
    <script>window.__lv = ${lv}</script>
    <script src="/client.js"></script>
  </body>
</html>`;
    });
    const onMessage = (socket, message) => Match.value(message).pipe(Match.discriminatorsExhaustive('type')({
        hello: (hello) => {
            if (connections.has(socket))
                return;
            if (hello.user !== undefined)
                joined(socket, hello.user);
            connect(socket, hello);
        },
        mountResult: (message) => {
            const handle = connections.get(socket);
            // A result belongs to a widget a joined session started.
            if (handle === undefined)
                return;
            runFork(handle
                .result({ mid: message.mid, seq: message.seq, result: message.result })
                .pipe(Effect.catchCause((cause) => Effect.logError('mount result forward failed', cause))));
        },
        event: (event) => {
            const handle = connections.get(socket);
            // An event before any hello: join fresh. The event itself is
            // dropped; the client sends hello first, so only a misbehaving
            // client lands here.
            if (handle === undefined)
                return connect(socket, { gen: 0, seq: 0 });
            runFork(handle
                .event({
                target: event.target,
                event: event.event,
                payload: event.payload,
            })
                .pipe(Effect.catchCause((cause) => Effect.logError('event forward failed', cause))));
        },
    }));
    const server = yield* Effect.acquireRelease(Effect.sync(() => Bun.serve({
        port: options.port,
        idleTimeout: options.idleTimeout ?? 255,
        async fetch(request, server) {
            const routed = await options.route?.(request);
            if (routed !== undefined)
                return routed;
            const url = new URL(request.url);
            if (url.pathname === '/client.js') {
                return new Response(clientBundle, {
                    headers: { 'content-type': 'text/javascript' },
                });
            }
            if (url.pathname === '/live') {
                const sessionKey = url.searchParams.get('session');
                if (server.upgrade(request, { data: { sessionKey } }))
                    return;
                return new Response('expected websocket', { status: 426 });
            }
            if (url.pathname === '/') {
                const sessionKey = crypto.randomUUID();
                const html = await runPromise(page(sessionKey, options.user?.(request, sessionKey)));
                return new Response(html, { headers: { 'content-type': 'text/html' } });
            }
            return new Response('not found', { status: 404 });
        },
        websocket: {
            message(socket, raw) {
                Option.match(decodeMessage(String(raw)), {
                    onNone: () => runFork(Effect.logWarning('dropped a malformed message')),
                    onSome: (message) => onMessage(socket, message),
                });
            },
            close(socket) {
                connections.delete(socket);
                left(socket);
                // End the Join RPC with the socket, or the entity stays active forever.
                joinFibers.get(socket)?.interruptUnsafe();
                joinFibers.delete(socket);
            },
        },
    })), (server) => Effect.promise(() => server.stop(true)));
    yield* Effect.log(`${options.title} on ${server.url}`);
    return { url: server.url };
});
/** The browser applier beside this module: `.ts` from source, `.js` from the
 * built package, where tsc has emitted the whole client folder. */
const clientEntry = Bun.fileURLToPath(new URL(`../client/entry.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`, import.meta.url));
/** The client is untrusted: its messages are decoded once, here. */
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(WireMessage));
