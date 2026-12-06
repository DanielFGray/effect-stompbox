/**
 * The render gateway: one Bun WebSocket per connection, translated to the
 * `LiveView` entity's RPCs (design: docs/design/liveview-entity-session.md).
 *
 *  - GET / → `Paint` → the SSR page embedding `__lv = {session, root, gen,
 *    events, user}`.
 *  - hello {gen, seq, user} → `Join` → the frame stream piped to the socket;
 *    the stream's end (a replacement's `bye`, or `error` after the budget)
 *    closes the socket.
 *  - every other client message → `Event`, buffered until the Join lands.
 *
 * The session key rides the upgrade URL's `?session=` param (set by the
 * page's `__lv.session`); frames carry sequence numbers so a reconnecting
 * page replays the journal when the range is retained.
 *
 * The gateway is app-agnostic: it takes the component, its shared layer, and
 * an optional `presence` pair. A host that serves more than this protocol
 * (the chat host serves the semantic API too) passes a `route` that runs
 * first and returns undefined to fall through.
 */
import { Duration, Effect, Layer, Stream } from "effect"
import type { Component } from "effect/ui"
import {
  LiveViewClient,
  liveviewLayer,
  type LiveViewHandle
} from "./Entity.ts"

export interface GatewayOptions {
  readonly port: number
  /** The component every session mounts. */
  readonly component: Component.Any
  /** Its initial props; identity arrives later, over `hello`. */
  readonly props: unknown
  /** Services every session mount shares, such as one RoomHub. */
  readonly layer?: Layer.Layer<any> | undefined
  /** Maps a connection's user to the root's props; see liveviewLayer. */
  readonly identify?: ((user: string) => unknown) | undefined
  /** How long a session with no requests stays resident. */
  readonly entityMaxIdleTime?: Duration.Input | undefined
  /** Seconds an idle HTTP connection may live. SSE needs the ceiling (255);
   * the default 10 would drop a quiet subscription between heartbeats. */
  readonly idleTimeout?: number | undefined
  /** The browser entry module, bundled once at startup. */
  readonly clientEntry: string
  readonly title?: string
  readonly styles?: string
  /** The SSR page's claimed user. Without one the connection is anonymous. */
  readonly user?:
    | ((request: Request, sessionKey: string) => string | undefined)
    | undefined
  /** Tried before the gateway's own routes; undefined falls through. */
  readonly route?:
    | ((request: Request) => Response | Promise<Response> | undefined)
    | undefined
  /** Presence by connection: `join` on hello, `leave` on close. */
  readonly presence?:
    | {
        readonly join: (user: string) => Effect.Effect<void>
        readonly leave: (user: string) => Effect.Effect<void>
      }
    | undefined
}

interface SocketData {
  /** The page's `__lv.session`, from the upgrade URL's ?session= param. */
  readonly sessionKey: string | null
}

export const startGateway = (
  options: GatewayOptions
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const client = yield* LiveViewClient

    /** The browser bundle, built once at startup: per-request Bun.build is a
     * CPU cost and a failure point on the hot path. */
    const clientBundle = yield* Effect.promise(() =>
      Bun.build({
        entrypoints: [options.clientEntry],
        target: "browser",
        format: "esm"
      })
    )

    /** Per-connection state: the claimed handle, and the user it joined as. */
    const connections = new Map<
      Bun.ServerWebSocket<SocketData>,
      { readonly handle: LiveViewHandle }
    >()
    const users = new Map<Bun.ServerWebSocket<SocketData>, string>()
    /** The fiber draining each socket's Join stream. A closed socket must
     * interrupt it: an un-interrupted stream keeps the RPC active, so the
     * entity never goes idle and its mount Scope never closes. */
    const joinFibers = new Map<
      Bun.ServerWebSocket<SocketData>,
      ReturnType<typeof Effect.runFork>
    >()

    const joined = (socket: Bun.ServerWebSocket<SocketData>, user: string): void => {
      users.set(socket, user)
      if (options.presence !== undefined) {
        void Effect.runPromise(options.presence.join(user)).catch(
          (error: unknown) => console.error("presence join failed:", error)
        )
      }
    }

    const left = (socket: Bun.ServerWebSocket<SocketData>): void => {
      const user = users.get(socket)
      users.delete(socket)
      if (user !== undefined && options.presence !== undefined) {
        void Effect.runPromise(options.presence.leave(user)).catch(
          (error: unknown) => console.error("presence leave failed:", error)
        )
      }
    }

    const server = Bun.serve<SocketData>({
      port: options.port,
      idleTimeout: options.idleTimeout ?? 255,
      async fetch(request, server) {
        const routed = await options.route?.(request)
        if (routed !== undefined) return routed
        const url = new URL(request.url)
        if (url.pathname === "/client.js") {
          return new Response(clientBundle.outputs[0], {
            headers: { "content-type": "text/javascript" }
          })
        }
        if (url.pathname === "/live") {
          const sessionKey = url.searchParams.get("session")
          if (server.upgrade(request, { data: { sessionKey } })) return
          return new Response("expected websocket", { status: 426 })
        }
        if (url.pathname === "/") {
          const sessionKey = crypto.randomUUID()
          const user = options.user?.(request, sessionKey)
          const page = await Effect.runPromise(
            Effect.gen(function* () {
              const handle = yield* client.at(sessionKey)
              const painted = yield* handle.paint()
              const lv = JSON.stringify({
                session: sessionKey,
                root: painted.root,
                gen: painted.gen,
                events: painted.events,
                ...(user === undefined ? {} : { user })
              })
              return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${options.title ?? "efxr"}</title>
    ${options.styles === undefined ? "" : `<style>${options.styles}</style>`}
  </head>
  <body>
    <div id="app">${painted.html}</div>
    <script>window.__lv = ${lv}</script>
    <script src="/client.js"></script>
  </body>
</html>`
            }).pipe(Effect.scoped)
          )
          return new Response(page, {
            headers: { "content-type": "text/html" }
          })
        }
        return new Response("not found", { status: 404 })
      },
      websocket: {
        message(socket, raw) {
          const message = JSON.parse(String(raw)) as {
            type: string
            gen?: number
            seq?: number
            user?: string
            target?: number
            event?: string
            payload?: unknown
          }
          const send = (frame: unknown): void => {
            // Bun drops a frame and returns 0 when the socket's buffer is
            // full; a silent loss would look like a protocol bug.
            if (socket.send(JSON.stringify(frame)) === 0) {
              console.error("[gateway] dropped a frame: socket backpressure")
            }
          }
          const closeSocket = (code: number, reason: string): void => {
            socket.close(code, reason)
          }
          const connect = (key: string, join: {
            readonly gen: number
            readonly seq: number
            readonly user?: string
          }): void => {
            const fiber = Effect.runFork(
              Effect.gen(function* () {
                const handle = yield* client.at(key)
                connections.set(socket, { handle })
                const frames = handle.join(join)
                // The stream ends when this connection is replaced (a `bye`
                // frame precedes it) or the session errors past its budget.
                yield* Stream.runForEach(frames, (frame) =>
                  Effect.sync(() => send(frame))
                )
                closeSocket(1000, "stream ended")
                return void 0
              }).pipe(
                Effect.catchCause((cause) => {
                  console.error("join stream failed:", cause)
                  return Effect.sync(() => {
                    closeSocket(1011, "session failed")
                  })
                })
              )
            )
            joinFibers.set(socket, fiber)
            fiber.addObserver(() => joinFibers.delete(socket))
          }
          if (message.type === "hello") {
            if (connections.has(socket)) return
            if (message.user !== undefined) joined(socket, message.user)
            connect(
              socket.data.sessionKey ?? crypto.randomUUID(),
              {
                gen: message.gen ?? 0,
                seq: message.seq ?? 0,
                ...(message.user === undefined ? {} : { user: message.user })
              }
            )
            return
          }
          const connection = connections.get(socket)
          if (
            message.type === "event" &&
            message.target !== undefined &&
            message.event !== undefined
          ) {
            const event = {
              target: message.target,
              event: message.event,
              payload: message.payload
            }
            if (connection === undefined) {
              // An event before the hello landed: join fresh and let it be
              // the first dispatch.
              connect(socket.data.sessionKey ?? crypto.randomUUID(), {
                gen: 0,
                seq: 0
              })
              return
            }
            void Effect.runPromise(
              connection.handle.event(event)
            ).catch((error: unknown) =>
              console.error("event forward failed:", error)
            )
          }
        },
        close(socket) {
          connections.delete(socket)
          left(socket)
          // End the Join RPC with the socket, or the entity stays active forever.
          joinFibers.get(socket)?.interruptUnsafe()
          joinFibers.delete(socket)
        }
      }
    })

    console.log(
      `${options.title ?? "efxr"} on http://localhost:${server.port}`
    )
    yield* Effect.never
  }).pipe(Effect.provide(liveviewLayer({
    component: options.component,
    props: options.props,
    identify: options.identify,
    entityMaxIdleTime: options.entityMaxIdleTime,
    layer: options.layer
  })))
