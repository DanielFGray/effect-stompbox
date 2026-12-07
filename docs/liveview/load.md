# LiveView under load: 100 users typing in one room

Status: measured in the spike, before the module moved into stompbox. One Bun process, one
core of an 8-core Linux box, bun 1.4.5, effect 4.1.7. The app was a chat room: LiveView
render sessions and a JSON API over one in-memory room service. The harnesses named below
were not kept; the numbers are the record.

## Method

- `scripts/load/probe.ts` — the delivery oracle. It opens N real WebSocket
  clients (SSR page → `hello` with the page's `gen`), waits for them to
  connect and for the join burst to settle, then posts M messages through the
  semantic API. Every client counts the message rows it received, so the
  report says whether the server _sent_ the fan-out, not only whether it
  accepted the sends.
- `scripts/load/run.ts` + `scripts/load/chat.js` — the k6 client. Each VU is
  a browser-shaped client that types and submits its own message every
  `EVERY` ms, and measures send → row-received latency. k6 reports what a
  user feels; it is not a delivery oracle (see the caveat).
- The hub's own history is read after each run: it is the authority on what
  was accepted.

Both harnesses start a fresh host on an ephemeral port. `PRIME` pre-loads N
messages with no clients so a run can start against a long room.

## End-to-end capacity at 100 render clients

`probe.ts`, N=100, 50 messages per run, one message at a time per POST:

| messages already in the room | 50 new messages | rate  | per message |
| ---------------------------- | --------------- | ----- | ----------- |
| 0                            | 0.87 s          | 57 /s | 17 ms       |
| 200                          | 5.0 s           | 10 /s | 100 ms      |
| 500                          | 9.9 s           | 5 /s  | 199 ms      |
| 1000                         | 18.8 s          | 3 /s  | 377 ms      |

Every one of the 100 clients received all 50 messages in every run
(`delivered 50/50`). The hub accepted every message (history matches). The
loss k6 reports at high VU counts is the k6 client falling behind, not the
server dropping: the fast Bun client sees 100%.

The same shape appears when the clients join a long room: connecting 100
clients takes 2.5 s to an empty room, 5.2 s at 200 messages, 10.8 s at 500 and
21.0 s at 1000. With presence off (`NOPRESENCE=1`) the join stays at 2.5 s
even at 1000 messages, so that cost is the join fan-out, not the SSR paint
(a single page still paints in 30–50 ms; the HTML is 64 KB at 1000 messages
and 173 KB at 2000).

## The user-visible number: 100 users typing every 3 s

`run.ts`, 100 VUs, each submits one message per 3 s, 30 s of load, 8 s drain:
**16 messages/s offered, server at 89–103% of one core, median time from
submit to seeing the message on the sender's own page 13.3 s, p95 16.3 s**
(that run's history started at 0 and grew to 500). The backlog grows: a
shorter 20 s run of the same shape measured 2.7 s median, so the delay is the
queue, not a fixed cost. Memory follows the backlog: 85 MB at start, 407 MB
after 30 s, 719 MB after 60 s.

At 100 clients and one message every 3 s the offered rate is 33/s. The
room's capacity is 57/s when empty, 10/s at 200 messages and 3/s at 1000, so
the run spends most of its time above capacity and the backlog grows. It
keeps up at roughly one message every 10 s per 100 users while the room is
short, and less as history grows.

## Where the cost is: measured, not guessed

Traced one message through `api → publish → emit → rpc → socket` and timed the
render phases with `Renderer.slowPhases`. At 100 clients and 1000 messages of
history, one message costs **~300 ms**, split per session as:

| phase                                   | per session              | 100 sessions |
| --------------------------------------- | ------------------------ | ------------ |
| `update`                                | 0.01–0.03 ms             | ~2 ms        |
| `view`                                  | **2.2 ms** (max 9–18 ms) | **~250 ms**  |
| `flush` (view + host writes)            | 2.6–3.2 ms               | ~300 ms      |
| api (`hub.send`)                        | —                        | 3–12 ms      |
| wire (`JSON.stringify` + `socket.send`) | —                        | 0 ms         |

So the answer is the **view**, not the transport:

- `flush` includes `view`; the host writes and the frame emit add ~0.4 ms.
- The frame is emitted by each session right after its flush; the gateway
  drains all 100 frames in ~6 ms after the render burst, and the socket write
  is 0 ms (it buffers; a plain Bun broadcast measures 3.6 µs/send).
- A message frame stays 447 bytes / 7 ops regardless of history, so it is not
  serialization or the journal.
- The cluster's `entityReplyPollInterval` was not the cause: setting it to
  10 ms changed nothing. Nor did `simulateRemoteSerialization: false`.
- The API and the frame schema are noise at this scale.

**Windowing the view fixes it.** With the same model (all 1000 messages) but a
view that renders the last 20 rows, the same load drops from **298 ms to
18 ms per message** (16×), with 100% delivery. That is the empty-room cost.
The model update and the fan-out fan are already cheap; the list render is the
whole slope.

- **Joins fan out the same way.** Each join publishes a presence event and
  every session re-renders; 100 joins into a 1000-message room is 100 × 100
  full-list renders, which is the 21 s connect time. Presence changes the
  presence line only, but the single room component rebuilds everything.

## Levers for a large shared view

1. **Window the list.** Render the last K messages and a "load earlier"
   control. It changes history semantics, so it is a product decision; the
   same-host measurement above: 298 ms → 18 ms per message at 100 clients
   and 1000 messages of history.
2. **Split the room component.** Messages and presence in separate components
   with separate models: a presence event then stops rebuilding the list, and
   the list can subscribe to its own slice.
3. **Coalesce presence.** A burst of joins is one state change; publishing a
   whole-members snapshot per join amplifies it N×.
4. **Coalesce and batch.** After windowing, the per-message cost is ~18 ms at
   100 sessions; the next ceiling is the join burst and the one-flush-per-event
   model. Batching several subscription events into one flush would cut both.

Without a windowed view, the sizing is: a single process serves tens
of live chat sessions comfortably and saturates near 100 when the history is
short. With a 20-row window it holds ~55 messages/s at 100 clients even with
1000 messages of history, which is above the 33/s of 100 users typing every
3 s. That is measured, but the spike's app never shipped the window.
