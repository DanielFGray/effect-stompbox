# LiveView client hooks: running mounts in the browser

How a liveview session runs Effect UI mounts and element commands, whose work needs a real
DOM element. The wire contract this extends is `wire-protocol.md`.

## 1. The problem

An Effect UI mount (`h.div.onMount(AttachEditor({ text }))`) hands a host node to code that
needs a DOM element: an editor, a chart, a measurement. A liveview session renders on the
server, where no DOM exists. `HtmlCommand.focus` and its siblings have the same cause:
`Html.Host` acts on a DOM element.

## 2. The seam

`Renderer.Host.runsMounts` accepts a function as well as a boolean
(`effect/src/ui/Renderer.ts`, `HostMount`). The function runs in place of each mount's body,
with the mount's lifecycle unchanged: `send` delivers a result as the body would, and the
Effect is interrupted when the element goes. `TestHost` uses the same form. Nothing here
imports Effect UI internals (wire protocol kill criterion 6).

The stand-in sees a mount's public fields only: `HostMount.path`, `node`, and `mount`, whose
public fields are `name` and `args`. The body, the args Schema and the stream flag are absent
from the published types, and a mount has no result Schema.

## 3. The definition: `LiveMount`

```ts
import { LiveMount } from '@danielfgray/stompbox/liveview/mount'

export const AttachEditor = LiveMount.makeStream(
	'AttachEditor',
	{ args: { text: Schema.String }, result: Schema.String },
	(node: HTMLElement, { text }, changes) => Stream.callback<string>(/* … */),
)
export const mounts = LiveMount.registry([AttachEditor])
```

`LiveMount.makeStream` returns a real Effect UI `Mount` factory. A body with one result,
such as a measurement, is a stream that emits once. Views call it and `Mount.map` it as any mount, Scene tests assert on it
with `expectMount`, and on `BrowserHost` the body runs natively. It also keeps what liveview
needs: the args Schema, the result Schema and the body.

- The result Schema is required. A result arrives from the browser, so it is untrusted input
  (wire protocol §7.3), and the server decodes it before `send`.
- The body requires no services: the browser runs it with no Layer.
- A body that needs a large library loads it with `import()`. The module that defines the
  mount is imported on the server, which never runs the body.

`LiveMount.registry` collects definitions by name and rejects a duplicate name. The app's
registry module is imported by both sides:

- the server: `makeSession({ mounts })` and `Gateway.layer({ mounts, client })`;
- the browser: the app's client entry calls `start({ mounts })` from
  `@danielfgray/stompbox/liveview/client`.

`client` is the path of the app's browser entry, which the gateway bundles in place of the
default one, as a Phoenix app owns its `app.js`. The registry is then a typed import on both
sides, with no bundler plugin and no dynamic import. An app with no mounts passes neither.

`liveview/mount` and `liveview/client` import no server code, so the browser bundle does not
pull in `Bun` or the cluster.

## 4. The wire

Each running mount is a mount instance with its own id, `mid`, allocated by the server and
never reused in the session. Ops after `mount` address the instance, not the node: when a
view swaps the mount on one element, the old instance's `unmount` may arrive after the new
one's `mount`, and must not stop it.

New ops, server to client:

| Op          | Fields                             | Meaning                                                                     |
| ----------- | ---------------------------------- | --------------------------------------------------------------------------- |
| `mount`     | `mid`, `id`, `name`, `args`, `seq` | Start the named body on node `id`; number its results from `seq + 1`        |
| `mountArgs` | `mid`, `ack`, `args`               | A render changed the args; `ack` is the last result the server applied (§5) |
| `mountAck`  | `mid`, `ack`                       | The server applied results up to `ack` and the args did not change          |
| `unmount`   | `mid`                              | The instance ended; close the body's Scope                                  |
| `command`   | `id`, `name`, `options`            | Run an element command (§6)                                                 |

New message, client to server:

| Message       | Fields                 | Meaning                    |
| ------------- | ---------------------- | -------------------------- |
| `mountResult` | `mid`, `seq`, `result` | The body produced a result |

`args` and `result` travel encoded through their Schema's JSON codec (`Schema.toCodecJson`)
and are decoded on arrival with the same Schema.

### Server side

The wire host's `runsMounts` is a function. For each mount instance it:

1. looks the name up in the session's registry; an unknown name is a defect naming it;
2. records `mount`, with the encoded args and the instance's result count (0 at start);
3. waits for results, decoding each and passing it to `send`;
4. on exit, records `unmount`.

A `mountResult` reaches the session as a `Result` RPC. A result for an instance that is not
live, or one that fails to decode, is logged and dropped, as an event payload is; it still
counts as applied, so the client stops waiting for it.

At each `commit`, for every live instance, the host records `mountArgs` when the args
Schema's equivalence says the args changed since it last sent them (the test Effect UI uses,
whose `Mount.sameArgs` is not published), or `mountAck` when only the applied count moved.

Effect UI calls `host.commit()` before the callbacks that start mounts (`internal/kernel.ts`:
the committed queue runs after `host.commit`), so a `mount` op is recorded after its frame
has gone. An op recorded outside a commit schedules a flush on the next microtask, so it
leaves in a frame of its own. Every frame advances the generation, so a `hello` from a page
painted before that frame is not taken as current.

### Client side

The client keeps one widget per instance. A widget is the body run in its own Scope, with
`changes` fed from `mountArgs` and results posted as `mountResult`. The Scope closes on:

- `unmount`;
- `remove` of its node or an ancestor (the subtree walk in `NodeIds.forget`);
- `reset`, after which the snapshot's `mount` ops start the widgets again;
- the session's fatal `error`.

## 5. Echo

A widget that reports what the user does, and receives args the app derives from it, meets
the controlled-field problem of wire protocol §6.4. The editor sends "a", "ab", "abc". The
server's answer to "a" arrives while the editor shows "abc", and a body that applies args
that differ from its text rewinds the editor.

§6.4's rule (skip a write equal to a value still unanswered) does not fit a mount. A result
and the args are different types (`string` against `{ text }`), and only the app's `update`
relates them, so the client has nothing to compare. Sequence numbers replace the comparison.

**Server.** `update` applies a message synchronously inside `send`, and the render and its
commit follow in a scheduled flush. The applied count of an instance is the `seq` of the
last result whose `send` returned. The count therefore reaches the client on the commit that
renders it: in `mountArgs` if the args changed, in `mountAck` if they did not. A result that
renders nothing (one `Mount.map` maps to `Component.noop`, or one dropped at decode) reaches
no commit. For it, the instance yields once after `send` and then records `mountAck` if the
count has not been sent. The yield puts that check behind the flush `update` scheduled, on
the same scheduler.

**Client.** A widget keeps `posted`, the last `seq` it posted; `awaited`, the `seq` whose ack
it waits for (equal to `posted` while the socket stays up); and `held`, the newest args it has
not delivered. An ack is current when it is at least `awaited`.

- `mountArgs` with a current `ack`: deliver its args to `changes` and clear `held`.
- `mountArgs` with an older `ack`: store its args as `held`. They were rendered before
  results the server had not applied, and a later render will supersede them.
- `mountAck` with a current `ack`: deliver `held`, if any. The server has applied every
  result and says the args have not changed since `held`, so `held` is current.
- When the socket closes, set `awaited` to the last ack received and deliver `held`. A result
  sent on a socket that closed may never have arrived, and waiting for its ack would hold
  server changes until the user acts again. `posted` keeps counting, so no later result
  reuses a `seq` the server may have applied. Results posted while the socket is down wait in
  the outbox and go after `hello`, so only the ones in flight at the close are at risk.

A widget started by a `mount` op numbers its results from that op's `seq + 1`. A widget that
the browser restarts after a reset therefore continues the server's count instead of starting
again at 1, which would make every later ack look stale.

## 6. Element commands

`Html.Host`'s members are synchronous.

- `focus`, `blur`, `scrollIntoView` and `select` return nothing. The session's `Html.Host`
  records a `command` op for the element's node id, and the client makes the same call on its
  element.
- `measure`, `requestSubmit` and `showPicker` return a value at once, which a round trip
  cannot give. They throw a defect that names the command. A component that needs a
  measurement uses a mount that measures and sends the result.

A command is an act, not state, so a snapshot does not replay it. Commands recorded before
the session's first connection, such as an `autofocus`-style focus in `init`, would otherwise
be lost: the SSR page cannot express them, and a fresh client resets from a snapshot. The
host keeps those commands until the first `Join`. `Paint` takes the ones kept so far and puts
them in `__lv.commands`, which the client runs after adoption. The first `Join` sends the
rest after its snapshot: all of them with no page, and with a page the ones recorded after its
render.

## 7. First paint and reconnect

- `__lv.mounts` lists `[mid, node id, name, encoded args, seq]` for every live instance,
  because a matching `hello` sends no ops. The client starts them after adoption.
- The reconnect snapshot records a `mount` op after each mounted node's insert.
- A widget restarted by a reset or a reconnect starts from the current args. State the body
  kept only in the browser, such as the caret or the scroll position, is lost, as wire
  protocol §8 accepts for the rest of the page.

## 8. Verification

- Server, headless (`makeSession`): a component with a `LiveMount` editor records `mount`
  with the args; a `mountResult` updates the Model and records `mountArgs` with the right
  `ack`; a result mapped to `Component.noop` records `mountAck`; a bad result is dropped,
  acked, and the session lives; removing the element records `unmount`; swapping the mount
  on one element stops only the old instance.
- Client widget runtime, with plain objects for nodes: the Scope closes on each path in §4;
  held args are delivered on `mountAck` and on socket close, and the next result after a
  close continues `posted`; a widget started at `seq` 7 posts 8 next.
- Echo, end to end: the real session and the real client widget runtime joined by a
  transport that delays each direction by 50 ms, and a fake editor typing 12 characters 20 ms
  apart, with an unrelated event between two of them. The final text is exact and the editor
  is never rewound. The same run with the hold disabled rewinds, which shows the test can
  fail.
- `HtmlCommand.focus` in `init` reaches a client through `Paint` then `hello`, and through a
  `Join` with no `Paint`; `measure` fails with a defect naming it.

These do not cover a real browser. The client's DOM glue (`Applier.ts`) stays untested until
`LiveClient` can be driven without one.
