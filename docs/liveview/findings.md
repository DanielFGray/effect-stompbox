# LiveView: what the spike measured

Status: the measured record behind `/liveview`, taken in the spike that built it. The
contract is `wire-protocol.md`; session ownership is `entity-session.md`; capacity under
load is `load.md`.

## What the spike was for

Effect UI ships a renderer, a router, a query cache, SSR and a test harness. It does not ship
a server-owned session. The question was whether Effect's primitives can carry one, and
whether the interaction model is usable at real latency. Both now have measurements rather
than opinions.

## What is now known

| Claim                                                            | Evidence                                                                              |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| The public `Renderer.Host` seam is enough for a diff protocol    | No import of `internal/` or `#dev`; ops are recorded at `commit`, one frame per flush |
| Op granularity holds at scale                                    | A keyed 100-row list patch is 673 B; a counter click is 234 B                         |
| The network dominates, not the runtime                           | Click→DOM p50 1.3 ms localhost; 51.9 ms at +50 ms RTT                                 |
| A controlled field is unusable without local echo                | At 100 ms RTT, 12 chars typed: exact with echo, 6 lost without                        |
| SSR can paint the server's tree and adopt it                     | 12 tagged nodes, zero leftover markers, matched `hello` sends no ops                  |
| First paint is bounded by the server's settle choice, not by RTT | 22 ms route; FCP 100 ms localhost, 172 ms at +100 ms RTT                              |
| A root handler defect is recoverable                             | Restart with a 3/60 s budget; a full-tree reset on the same id space                  |
| Untrusted payloads can be rejected without killing the session   | Bad shape is logged and dropped before dispatch                                       |

Method: headless Chromium 156 over raw CDP; a TCP proxy adding 50 ms each way for the RTT
runs; byte counts from recording the page's WebSocket. Five runs, consistent within noise.
Cold first load in a fresh profile is ~50 ms slower than the steady-state numbers above.

## Lessons that generalize

These are the ones that cost time, in the order they bit.

1. **The message path is not the payload path.** A remote host cannot construct a Schema
   message; it sends a DOM event payload. Messages stay server-side, so the boundary schema
   is the payload codec, not the message union.
2. **Payload parity is the hidden contract.** The driver and the applier each passed while
   disagreeing about the `submit` shape. A DOM diff does not catch it; comparing Models
   does. Test the codec the browser runs, not a literal that resembles it.
3. **`preventDefault: true` is unsound for a remote host.** The client must decide before
   the round trip. On a deferred `keydown` handler it swallows every keystroke. The rule
   that works: prevent when the option says `always`, when the handler is a message value,
   or for `submit`; never for a deferred handler.
4. **A root update defect kills the tree and does not render the mount fallback.** The
   session has to notice (`Root.model()` is documented as `undefined` after a crash) and
   restart. A terminal error page is the wrong default; restart with a budget is better.
5. **Local echo is mandatory, and acknowledgements are cumulative.** Assigning
   `input.value` rewinds the caret even when the text is identical, so the write must be
   skipped, not applied harmlessly. Answers carry cumulative values, so the answer to
   keystroke 3 can arrive after keystroke 5 was sent; a queue of what was sent, matched
   against what arrives, is what separates stale acknowledgements from corrections.
6. **SSR adoption has a bootstrapping trap.** A matched `hello` discards the buffered
   `ready`, so the client must adopt from the page (`__lv.root`) before it asks the server
   anything. Any design that assumes a frame will arrive first is wrong on its happy path.
7. **A fixed settle sleep is a UX decision in disguise.** The SSR route's 150 ms wait cost
   116 ms of first paint. Replacing it with quiescence plus a budget keeps fast queries
   complete and slow ones correct, without paying the worst case every time.
8. **The gateway bundles `client.js` at startup.** After a client change, restart the server;
   a browser reload serves the old bundle. This cost one debugging round and belongs in any
   similar setup's notes.

## What to lift into Effect UI

Recorded here; filing is the repository owner's call.

- **A payload `Schema` on `on()`.** Today payload shapes are a convention table
  (`html/internal/payload.ts`), so every remote host re-derives them and validation happens
  in user code. `on("input", h, { payload: InputPayload })` would give one codec per event.
- **Root failures should render the mount `fallback`, and `Root` should expose the cause.**
  A session then needs no poll and no separate error path.
- **An SSR marker format carrying stable node ids.** Ours is 100 lines (`server/Serialize.ts`); it
  exists only because the built-in markers carry instance paths, which a dumb client cannot
  resolve.
- **`EventOptions` semantics for hosts that cannot decide synchronously.** The current
  `boolean | "always"` assumes the host sees the handler's return value.

## What not to build

v1 should not be hand-written. The pieces exist and each has a condition:

- `rpc/` with `RpcServer.layerHttp({ protocol: "websocket" })` and
  `RpcClient.layerProtocolSocket` when reconnect and heartbeat matter; that is the seq,
  ack, retry and ping work this protocol has not done.
- `cluster/Entity` when a session must survive a process or a deploy; one fiber per key is
  exactly the session model.
- `eventlog/` when the op stream needs durability or replay; the current ring-buffer plan is
  a weaker EventLog.

## The verdict

**Viable, and narrower than a general web framework.** Clicks are RTT-bound and fine: 52 ms
at +50 ms RTT. Typing is usable only with local echo, and even then long-form editing is
worse than a local field. What this model actually sells is a server-owned session: state
that outlives the browser, effects that run where the data is, and a client that cannot
diverge from the server's model.

That is an intranet, ops, and session-heavy shape — dashboards, admin tools, multi-user
documents — not a consumer site. The honest differentiator is not latency; it is durability,
which is precisely what `Cluster` and `Workflow` would give and what Phoenix LiveView needs
extra machinery to match.

## What happened next

The durable session was built on `cluster/Entity` with reconnect (`entity-session.md`), the
module moved into stompbox as `/liveview`, and the gateway decodes every client message with
a Schema. The four upstream asks above are still open. The harnesses that took these
measurements (a headless-Chromium driver, a protocol driver, the load probes) lived in the
spike's repository and were not kept; the numbers here are the record.

## What these numbers do not say

Headless Chromium on loopback, one client, an in-memory store, no TLS, no proxy in front of
the WebSocket beyond the one we added. The server ran on the same machine, so no WAN
behaviour, no packet loss, no mobile radio wake-up. Long-form typing, IME beyond composition
boundaries, and multi-tab were not measured. Treat the latency figures as a floor and the
byte figures as exact.

## Verified facts about Effect UI

- `Renderer.mount(component, props, container)` is public and takes any `Host` via
  `Renderer.layer(host)`; `Renderer.Host<Node>` is a documented public interface.
- The server host (`internal/serverHost.ts`) is a no-op phantom; HTML comes from a separate
  tree walk, so a live host that keeps its nodes conflicts with nothing.
- `Host.commit` runs once per flush after mounting. That is the batch point.
- Hosts own events: `setEvents` stores opaque handler values and the host calls
  `dispatch(event, handler, payload, onMessage?)` itself, which is the seam a wire needs.
- Event payload shapes are a convention table (`html/internal/payload.ts`), not Schemas; the
  browser applier carries a minimal port of it.
