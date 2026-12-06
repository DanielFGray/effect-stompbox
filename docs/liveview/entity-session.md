# Entity-owned LiveView sessions

Status: design for the durable-session phase. The wire contract stays
`liveview-wire-protocol.md`; this document only changes who owns the session.

## Goal and non-goal

**Goal.** A session has an id and an owner that outlives any connection. A dropped socket, a
page reload or a second tab rejoins the same session and resumes it: same Model, same
nodes, same in-flight Commands.

**Non-goal.** A session whose **UI state** survives a process restart. Effect UI can encode
and restore component state internally (`Component.restore`, `internal/stateRestore.ts`,
`paintCore(state)`), but `Renderer.mount` has no public state parameter, so a fresh process
cannot hand a mount its old Model. Persisting the _events_ and replaying them is not a
substitute: replayed events re-run side effects. This is recorded as the one capability
that needs an upstream change; it is phase C, not this phase.

What does survive a restart: the session is recreated (new Model), the first `Join` gets a
snapshot, and the app's durable store supplies the data. That is the same contract Phoenix
LiveView offers on deploy.

## Mapping

| Today (socket-owned)                  | Entity-owned                                         |
| ------------------------------------- | ---------------------------------------------------- |
| session lives in the socket's closure | session is an `Entity` keyed by session id           |
| `send(frame)` writes to the socket    | `Join` returns `Stream<Frame>`; the gateway pipes it |
| `receive(message)` from the socket    | `Event` RPC                                          |
| second connection is a second session | second `Join` replaces the first on the same entity  |
| crash restart remounts                | entity recreation remounts; `reset` + snapshot       |
| `RcMap` TTL                           | `entityMaxIdleTime` (default 1 min)                  |

The frames do not change. The browser still speaks the JSON wire from the contract; the
gateway translates between that wire and the entity's RPCs. The browser never speaks Effect
RPC in this phase.

## Protocol

```ts
const LiveView = Entity.make('LiveView', [
	Rpc.make('Join', {
		payload: { gen: Schema.Number, seq: Schema.Number },
		success: RpcSchema.Stream(Frame, Schema.Never),
	}),
	Rpc.make('Event', {
		payload: {
			target: Schema.Number,
			event: Schema.String,
			payload: Schema.Unknown,
		},
	}),
])
```

`Frame` is the union the wire already uses (`ready`, `ops`, `reset`, `error`), so the
gateway is a pipe, not a translator of semantics.

`Join` semantics, in order:

1. `gen` equals the session's generation and the adopted DOM is current: send no `ready` and
   no `ops`; stream live frames only.
2. `seq` is within the retained journal: replay frames after `seq`, then stream live.
3. Otherwise: send `reset { reason: "reconnect" }` and a snapshot of the tree as ops, then
   stream live.

The entity holds: the `LiveHost`, the mount fiber and its scope, a bounded op queue, the
commit generation, the last sequence, and a ring of the last N frames. `Event` dispatches
through the existing handler path and validates the payload at the edge, unchanged.

One connection per session: a new `Join` interrupts the previous stream and sends
`bye { reason: "replaced" }` to it. The mailbox serialises `Event` calls, so two connections
can no longer interleave dispatch — that race disappears with the model.

## Lifecycle

- The entity's scope builds the session: host, mount, queue. Closing the entity (idle
  timeout, runner shutdown) closes the mount's Scope, so Queries and Subscriptions stop.
- A process restart loses the entity; its next `Join` builds a new one and answers
  `reset` + snapshot.
- `entityMaxIdleTime` must be longer than a realistic reconnect window and shorter than
  "leaks forever". Start at 2 minutes; it is the only new configuration.

## Layering

```ts
LiveView.toLayer({ Join: ..., Event: ... }).pipe(
  Layer.provide(Sharding.layer),
  Layer.provide(MessageStorage.layerMemory),
  Layer.provide(RunnerStorage.layerMemory),
  Layer.provide(RunnerHealth.layerNoop),
  Layer.provide(Runners.layerNoop),
  Layer.provide(ShardingConfig.layer({ runnerAddress: Option.some(...), shardsPerGroup: 1 }))
)
```

One process, in-memory storage, a single runner. The same code moves to multiple runners by
changing those layers; nothing in the session or the wire assumes one process.

Whether `toLayer` builds handlers once per runner or once per entity determines where the
session is stored. The design assumes per entity, because one entity key is one session; the
skeleton must confirm it before the rest is built.

## Kill criteria

1. **Resume.** Drop the socket and reconnect with the same session id: the Model resumes
   (counter value intact), with zero frames when `gen` matches and one snapshot otherwise.
2. **Exclusivity.** Two connections: the first receives `bye { replaced }` and no later
   frames; the second works. No event is dispatched twice.
3. **Idle.** After `entityMaxIdleTime`, the mount's Scope is closed; a Subscription or
   Command that would fire proves it stopped.
4. **Restart.** Kill the process, reconnect: a new session, `reset` + snapshot, data
   refetched, UI state visibly lost, and the README says so.
5. **No regression.** The existing gate (typecheck, unit tests, protocol driver, browser
   smoke) stays green.
6. **Cost.** An idle session frees its tree; 100 sessions fit a stated memory budget.

## What this does not fix

- No UI-state durability across a restart (the wall above).
- No multi-node routing from the browser: the gateway terminates the WebSocket on one
  runner. Moving a live socket between runners is a phase of its own.
- No replay of the _event_ history, only the rendered-op journal.

## Measured

- **Resume, protocol.** A reconnect with `{ gen, seq }` inside the journal replays the missed
  frames and sends no reset; at the current sequence it sends nothing. Verified against the
  running server: `seq: 2` replayed the click patch, `seq: 5` sent zero frames.
- **Resume, browser.** Drop the page's socket: the client reconnects, the counter continues
  (1 → 2 rather than resetting), and the node count is unchanged, so the replay did not
  duplicate the tree. The client now tracks the last applied `seq` and buffers events fired
  between first paint and an open socket.
- **Exclusivity.** A second connection on the same session id sends `bye` to the first and
  closes it; the second resumes the same Model.
- **Idle.** `bun run check:idle` starts a server with a 500 ms idle window and a 200 ms
  Subscription, marks the Model with a click, disconnects, waits past the reaper, and rejoins:
  the session rebuilds from zero (counter 0). Note the cluster reaper resolves no finer than
  5 s (`entityReaper.ts`), so the wait is bounded below by that, not by `maxIdleTime`.
- **No regression.** Typecheck, 22 unit tests, the protocol driver and the idle check pass.

Two defects surfaced while measuring:

1. The gateway never interrupted a socket's Join fiber on close, so the RPC stayed active and
   the entity never went idle. A closed socket now interrupts the fiber.
2. The client dropped events fired between first paint and an open socket. They are buffered
   and flushed after `hello`.

Not measured: a real process kill (the entity is in-memory, so it is the same path as the
idle case), and the memory budget for idle sessions.

## Work split

- **Server track:** the entity, its handlers and layers; refactor `session.ts` into an
  entity-scoped session factory that the handler builds.
- **Gateway track:** the Bun WebSocket adapter that joins, pipes the frame stream to the
  socket, forwards `Event`, and enforces replacement; reconnect and idle tests; the browser
  reconnect measurement.
- **Both:** migrate the demo, then README and the wire doc's v1 section.
