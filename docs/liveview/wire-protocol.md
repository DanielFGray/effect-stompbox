# LiveView wire protocol

Status: the contract `src/liveview/` implements. It began as the design for the first
LiveView spike, so §12 records that spike's measurements and §13 its open decisions at
the time; a section marked not-yet-in-code is still design. The `Renderer.Host` interfaces
are those of `effect/ui` (effect 4.2).

This document decides the bytes and the state machine. It does not decide how the server
host is wired into a specific HTTP framework, and it does not decide the session store's
backend.

## 0. The claim

A server-owned Effect UI tree can drive a browser by sending DOM operations, because the
renderer already talks to a `Host` of ten DOM methods. The browser can then be a dumb
applier with no Effect, no component code, and no model.

If that holds, the client bundle is a few hundred lines, interaction is one round trip, and
the model never leaves the server.

## 1. Architecture in one page

```
            server                                      browser
  ┌──────────────────────────────┐          ┌─────────────────────────────┐
  │ Component tree (Model,update)│          │ live.js                     │
  │ Query cache, Layers, Scope   │          │  nodes: Map<id, Node>       │
  │                              │          │  events: Map<id, EventRec>  │
  │ wireHost (Renderer.Host)     │  patch   │  apply(ops)                 │
  │   createElement  ────────────┼─────────▶│   create / text / attr ...  │
  │   setEvents (names only)     │          │                             │
  │                              │  event   │  delegated listener         │
  │ dispatch(event, handler,pl)  │◀─────────┼── {id, name, payload}       │
  │   -> inst.message -> send    │          │                             │
  └──────────────────────────────┘          └─────────────────────────────┘
```

Three invariants:

1. Handler values, Models, Commands, Layers and capabilities never cross the wire. The
   client learns that node `42` handles `click`; it never learns what the handler does.
2. Nodes are addressed by id, never by path. The only structural queries the renderer
   makes (`parentOf`, `nextOf`) are answered on the server from its own node table.
3. Every server-to-client frame belongs to one commit and carries a sequence number. A gap
   in the sequence is repaired by a snapshot, never by replay from an unknown point.

## 2. The seam: public `Renderer.Host`, not internal `kernel.ts`

Effect UI has two host shapes:

| Shape    | File                            | Used by                                                               |
| -------- | ------------------------------- | --------------------------------------------------------------------- |
| Public   | `src/Renderer.ts` `Host<Node>`  | `Renderer.layer(host)`, `Renderer.mount(component, props, container)` |
| Internal | `src/internal/kernel.ts` `Host` | the kernel, through `bridge()` in `internal/runtime.ts`               |

**Decision: the wire host implements the public shape.** Reasons:

- `internal/kernel.ts` is marked `@internal` and imports `#dev`. Depending on it makes the
  package depend on unexported aliases, which is a wall (see §12, kill 6).
- `Renderer.layer` and `Renderer.mount` are the documented extension point, and
  `Renderer.mount` takes any host: it requires `Renderer | Scope | HostOf<V>`, not a DOM.
- `bridge()` already adapts public to kernel. Re-implementing that adaptation is work with
  no upside.

Differences the implementer will meet, recorded so nobody re-derives them:

| Public (`Renderer.Host`)                         | Internal (`kernel.ts` `Host`)                                    |
| ------------------------------------------------ | ---------------------------------------------------------------- |
| `setEvents(node, handlers, dispatch, options)`   | `setEvents(node, rec, first)` where `rec.v.handlers`, `rec.inst` |
| `remove(node)`                                   | `remove(parent, node)`                                           |
| `parentOf(node): Node \| undefined`              | `parentOf(node): N`                                              |
| `nextOf(node): Node \| undefined`                | `nextOf(node): N \| null`                                        |
| `insertBefore(parent, node, ref \| undefined)`   | `insert(parent, node, before \| null)`                           |
| required: `elements`, `controlled`, `runsMounts` | required: none of those                                          |

### 2.1 Every Host method classified

Required by the public interface:

| Method                                         | Class                                                | Where it runs                   |
| ---------------------------------------------- | ---------------------------------------------------- | ------------------------------- |
| `createElement(tag, props)`                    | op `create`                                          | wire                            |
| `createText(text)`                             | op `createText` then `setText`                       | wire                            |
| `setText(node, text)`                          | op `setText`                                         | wire                            |
| `setAttr(node, name, value, previous?)`        | op `setAttr`                                         | wire                            |
| `setProp(node, name, value)`                   | op `setProp`                                         | wire                            |
| `insertBefore(parent, node, ref?)`             | op `insert`                                          | wire                            |
| `remove(node)`                                 | op `remove`                                          | wire                            |
| `setEvents(node, handlers, dispatch, options)` | op `events` (names and preventDefault booleans only) | wire, handlers stay server-side |
| `parentOf(node)`                               | query                                                | server-local                    |
| `nextOf(node)`                                 | query                                                | server-local                    |
| `elements`                                     | constant `["html"]`                                  | server + client                 |
| `controlled`                                   | boot constant                                        | client                          |
| `runsMounts`                                   | `false` in v0                                        | server                          |

Optional:

| Member                          | Decision                                            |
| ------------------------------- | --------------------------------------------------- |
| `commit()`                      | flush boundary: end the current op batch (see §4.3) |
| `head(head)`                    | op `head`; v0 applies `title` only                  |
| `clear(parent)`                 | op `clear`                                          |
| `createContainer()`             | op `container`                                      |
| `removeChildren(parent, nodes)` | do not provide; `remove` is enough                  |
| `normalizeAttrs(node, attrs)`   | server-local pass-through                           |
| `unmounting(container, nodes)`  | client-local: drop the container                    |
| `events` (`HostEvents`)         | do not provide; the browser client owns listeners   |
| `hydration`                     | do not provide; adoption is our own (§5)            |
| `viewTransition`                | do not provide in v0                                |
| `hot`                           | `false`                                             |

`runsMounts: false` is a deliberate acceptance: no `onMount`, no refs, no focus or scroll
commands, no canvas, no file-input plumbing in v0. That is the largest fidelity limit in
the design and it appears again in §12.

### 2.2 Element commands: fail loudly, do not stub

`src/liveview/server/Session.ts` provides `HtmlHost.of({ focus: () => {}, blur: () => {}, … })`.
That makes `HtmlCommand.focus`, `scrollIntoView`, `measure`, `select`, `requestSubmit` and
`showPicker` succeed and do nothing. A silent no-op is the failure this project is supposed
to refuse: a focus trap or a scroll-into-view will "work" and the user will see nothing
happen.

Two honest options, and the choice is the coordinator's:

1. Omit the `HtmlHost` layer. A component that requires it then fails to mount with a
   missing-service defect, which is visible and attributable.
2. Forward the commands as ops (`{ op: "focus", id }`, `{ op: "scroll", id, top, left }`,
   and a `measure` request/response pair), which is real LiveView work and belongs after
   v0.

A third option — a stub that logs in dev — is a middle ground, but only acceptable if the
log is loud and names the command and the component path. Do not ship the silent version.

## 3. Node identity

The server's node value is not a DOM node. It is a handle, and `src/liveview/server/Host.ts`
already implements it:

```ts
interface LiveNode {
	readonly id: number // 0..2^53-1, monotonic per session, never reused
	tag: string | undefined // element only
	text: string | undefined // text only
	attrs: Record<string, string | undefined>
	props: Record<string, unknown>
	children: Array<LiveNode>
	parent: LiveNode | undefined
	events:
		| {
				readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>
				readonly options: Readonly<Record<string, View.EventOptions>>
				readonly dispatch: Renderer.Dispatch
		  }
		| undefined
}
```

- Ids are per session and never reused, so a stale op names a node that is gone rather
  than a different node. A reused id would make a late event silently target the wrong
  element.
- `parentOf` reads `parent`. `nextOf` reads `parent.children[indexOf(node) + 1]`. That is
  O(siblings), which is fine: the runtime asks it while computing one child's range, not
  while scanning the tree.
- `nodes: Map<number, LiveNode>` answers `nodeAt` and `dispatchAt`. A removed node is
  dropped from the map, so an event for it is unknown and gets the handling in §10.
- Attribute `data-lv` carries the id in SSR markup (§5). Ids are also the only addressing
  in ops, so no path encoding ever crosses the wire.

Why not paths: an instance path (`/Counter[likes]/...`) changes when a subtree is
reparented or keyed, and the client has no instance tree to resolve it against. Node ids
survive reparenting, which is exactly what an op stream needs.

## 4. Frames and ops

**Conformance note.** `src/liveview/Wire.ts` already defines a v0 subset, and that code is the
source of truth for names. This section restates v0 exactly, then names the v1 additions.
A difference between the two is a planned step, not a contradiction. If the code and this
document disagree on a v0 name, the code wins and this document is wrong.

### 4.1 v0, as implemented

```ts
// server -> client
type Frame =
	| { type: 'ops'; ops: ReadonlyArray<Op> } // one flush, drained at commit
	| { type: 'ready'; root: number } // the session mounted; `root` is the container id

// client -> server
type WireMessage =
	| { type: 'event'; target: number; event: string; payload: unknown }
	| { type: 'ping' }
```

The container is a real node on both sides: the server mounts into it and never sends it,
and the client adopts its own root element (`#app`) under the id `ready.root`. That is why
the first `insert` works without a synthetic container op.

### 4.2 v1 additions (not yet in `src/liveview/Wire.ts`)

These exist because v0 cannot survive a reconnect, and because SSR adoption needs them.

```ts
type FrameV1 =
	| Frame
	| {
			type: 'welcome'
			session: string
			seq: number
			mode: 'resume' | 'reset'
			gen: number
			events: EventTable
	  }
	| { type: 'snapshot'; seq: number; ops: Op[] } // client clears the container first
	| { type: 'head'; title: string | null }
	| { type: 'error'; fatal: boolean; path?: string; message: string }
	| { type: 'bye'; reason: 'idle' | 'replaced' | 'shutdown' }

type WireMessageV1 =
	| WireMessage
	| {
			type: 'hello'
			session: string | null
			render: string | null
			seq: number
			gen: number
	  }
	| { type: 'resync'; reason: 'gap' | 'unknown-id' | 'apply-error' }
	| { type: 'ack'; seq: number }
	| { type: 'bye' }
```

`ops` frames gain `seq` in v1. Until then the server may send them without one, and the
client must treat every `ops` frame as the next in order (which is correct on one socket
and wrong after a reconnect, hence v1).

### 4.3 Ops, as implemented

```ts
type Op =
	| { op: 'create'; id: number; tag: string }
	| { op: 'createText'; id: number }
	| { op: 'setText'; id: number; text: string }
	| { op: 'setAttr'; id: number; name: string; value: string | null }
	| { op: 'setProp'; id: number; name: string; value: Json }
	| { op: 'insert'; parent: number; id: number; before: number | null }
	| { op: 'remove'; id: number }
	| {
			op: 'events'
			id: number
			eventOptions: Readonly<Record<string, unknown>>
			preventDefault: Readonly<Record<string, boolean>>
	  }
```

Rules:

- One `commit()` call ends one `ops` frame. Many Host calls, one frame, one render. A
  commit with no ops sends no frame.
- Ops apply in array order. `create` and `createText` precede any op that names the id.
  `insert` establishes the parent; an op that names an unknown id is a fatal apply error
  (§10).
- A node is created empty. `create` carries no props: the runtime calls `setProp` for each
  one afterwards, and `setText` after `createText`. Do not "optimize" props into `create`,
  because a view can change a prop without replacing the node.
- `value: null` on `setAttr` means remove. `setProp` cannot express removal; see §4.4.
- No op carries a handler value. `events` carries the event names (as the keys of
  `preventDefault`) and, per name, the options verbatim plus whether the client must prevent
  the default.
- An `events` op replaces a node's record wholesale, and **the op stream can repeat one**. The
  client must therefore be idempotent per `(id, name)`: remove the old listener before
  attaching, or delegate once at the root. Adding a listener per op accumulates duplicates,
  and every duplicate sends its own event.
- Optional host methods add optional ops if the host implements them: `clear` becomes
  `{ op: "clear"; parent }`, and `createContainer` becomes `{ op: "container"; id }`.
  Neither is in v0.

### 4.4 `Json`, and the `undefined` gap

`setProp` receives `unknown`, and `src/liveview/server/Host.ts` currently encodes it as:

```ts
wire = JSON.parse(JSON.stringify(value ?? null))
```

That has three consequences worth naming:

- `undefined` becomes `null`, not "unset". `setProp(name, undefined)` is how the runtime
  removes a property, so the client will write `null` where the browser host deletes. Fix
  the encoder to emit a distinct removal form (`{ $: "u" }` or omit the op and send
  `{ op: "setProp", name, value: null, remove: true }`), and teach the client to delete.
- A function, `symbol`, `File`, `Blob` or `Date` becomes `null` silently. At minimum, log
  the node id, the property name and the type in dev, so a missing value is explainable.
  In production, dropping is acceptable; a silent `null` is not.
- A cycle throws, the `catch` sets `null`, and the app renders a `null` where a value
  should be. Same treatment: log in dev.

Decision for v1, when the transport firms up: either restrict the type to JSON's own
values and encode removal explicitly, or keep `undefined` and require a transport that
preserves it (`structuredClone`, MessagePack and `MessagePort` all do; `JSON.stringify`
does not). Pick one before changing transports.

Consequence to record in the app's documentation: a prop whose value is a `File`, a class
instance or a function cannot cross. That is already true of server rendering; the wire
makes it explicit.

## 5. SSR first paint and adoption

`HtmlServer`'s markup is not reusable: it brackets instance ranges with
`<!--[path-->`/`<!--]path-->` markers (`html/internal/markers.ts`), which the client cannot
resolve without the instance tree. The wire host therefore serializes its own node tree.

### 5.1 Markup

- Element: `<tag ...attrs data-lv="42">children</tag>`. A `data-lv` a view set itself is
  dropped, so it cannot shadow the node id.
- Text: `<!--lv:42-->text`. A comment carries the id because a text node cannot hold an
  attribute, and wrapping text in an element changes layout and selectors. An empty text
  node leaves no node in HTML, so the client creates one where the comment was; otherwise a
  later `setText` would address nothing.
- Container: `#app` is the container and the server never serialises it. The client maps it
  to `ready.root`, which is also the parent id every top-level `insert` names.
- Reflected props: `value`, `checked`, `selected`, `disabled` and `open` are written as
  attributes so a controlled field paints with the right state. Every other prop stays
  client-side; `setProp` re-applies it on the first patch anyway.
- Attribute escaping is HTML standard; text is escaped for `<`, `&`, and `>`; attributes also
  escape `"`.

Cost: one comment per text node. With gzip this is small; the conformance suite in §11
measures bytes per page, and §12 sets the limit.

### 5.2 Adoption algorithm (client)

1. Read `window.__lv = { session?, gen, events }` from an inline script (or a
   `<meta name="lv" content="…">` plus a JSON script when CSP forbids inline script).
   `events` is the adoption-time event table, because the SSR markup has no handler
   metadata and a node that has a handler may never change afterwards. `gen` is the
   server's commit generation when the markup was rendered.
2. `document.querySelectorAll("[data-lv]")` into `nodes`.
3. `TreeWalker` over comments whose data matches `/^lv:(\d+)$/`; map id to
   `comment.nextSibling` (the text node), then remove the comment.
4. Store `events` as the initial event table (§7.2). In v1 the same table arrives in
   `welcome` instead, and the page copy is only a first-paint optimisation.
5. Mark the client `adopted` and start applying patches; no patch is applied before adoption
   completes.

On socket open the client sends `{ type: "hello", gen, seq }` with the page's `gen` (0 when
there is no SSR) and the last frame sequence it applied (0 on a fresh page). Both are
required: the gateway decodes every client message with the `WireMessage` Schema
(`src/liveview/Wire.ts`) and drops one that does not match. The server compares it with its own generation: equal means the adopted DOM is
current and it sends nothing; different means it sends `reset` and then a snapshot of the
tree as ops, which is the same recovery path a crash and a reconnect use.

`hello` may also carry `user?: string`, a display handle copied from the SSR page's
`__lv.user` (`?user=`, or a guest name derived from the session key). The gateway passes it
on `Join`; the entity maps it to the root's props through the host's `identify` hook, so the
component learns who is viewing a durable session without a remount. It is **not
authentication** — the value is client-supplied. Presence is a transport fact, not a wire
message: the render gateway joins the room on `hello` and leaves on socket close, exactly as
the semantic SSE handler joins on subscribe and leaves on `onExit`. Both share one
connection-counted room, so two tabs of one name are one presence.

### 5.3 Generation check

v0 has no SSR and no `seq`, so `ready` carries only `{ root }`. The moment SSR adoption
lands, `ready` must also carry `{ seq, gen }`: `gen` is the server's sequence at the moment
the markup was serialized. Without it the client cannot tell whether the adopted DOM is
already stale, and a page whose data changed between render and connect would silently
diverge.

With SSR, the client sends `gen` in `hello` and the server answers:

- `mode: "resume"` when `gen === seq` and the session is alive: no ops, the adopted DOM is
  already correct.
- `mode: "reset"` otherwise: `snapshot` follows, and the client clears the container and
  rebuilds from ops.

Without `hello`, the client compares `ready.seq` with `__lv.gen` itself and asks for a
reset (`resync`) when they differ. That is the same rule with one fewer round trip.

A reset is correct but costs a full render, so a page that resets on every load has no SSR
benefit. §12 caps the rate.

### 5.4 Session lifecycle at SSR

The SSR handler mounts the tree with the wire host, renders, serializes, and **keeps the
session, paused**: no subscriptions, no timers, no fibers, `Scope` retained. It returns a
`render` token in the page and a TTL (default 60 s for an unclaimed render). `hello` with
that token resumes the same tree, so ids and model match what the user saw. A render token
that expires is dropped and the client gets a `snapshot`.

v0 has no `hello`, so it has two honest choices: send a first `{ type: "resume", render }`
frame that v0 treats as `hello` with an empty session, or accept a reset on every load. Do
not put the token in the socket URL: a URL reaches logs and proxies, and §9 keeps
identifiers out of them.

Why keep it: it removes the flash between first paint and first patch, and it is the only
way adoption is exact without re-rendering. Why the TTL: a crawl or a prefetch must not
allocate a live tree for every URL. The implementer may swap this for "re-mount on hello"
if the memory cost is worse than a reset; that is a measured choice, not a protocol change.

Multi-tab: the `session` id lives in `sessionStorage`, not a cookie, so two tabs never
share one tree. The SSR `render` token is one-shot and is not the session id.

## 6. Client applier

A plain ES module, no Effect, no framework. State machine:
`connecting → adopting → live → resyncing → closed`.

Data:

```js
nodes = new Map() // id -> Node
events = new Map() // id -> { names: Set<string>, preventDefault: Record<string, boolean> }
seq = 0 // last applied sequence (v1; 0 in v0)
ref = 0 // event ref counter
```

Op application:

- `create`: `document.createElement(tag)`; `nodes.set(id, el)`. Props arrive as separate
  `setProp` ops, so nothing to apply here.
- `createText`: `document.createTextNode("")`; a following `setText` fills it.
- `setText`: `node.data = text`.
- `setAttr`: `setAttribute` when the value is non-null, `removeAttribute` when `null`.
- `setProp`: assign `el[name] = value`; a missing value deletes (`delete el[name]`). Skip a
  no-op (`el[name] === value && name in el`), as the browser host does.
- `events`: replace the record for the node, attach per-node listeners for the
  non-bubbling names that need them, and update delegation facts.
- `insert`: `parent.insertBefore(node, before === null ? null : nodes.get(before))`.
- `remove`: `node.remove()`; drop from `nodes` and `events`. Remove descendants too, and
  any per-node listener attached to them.
- `clear` and `container`: only if the host implements those optional methods.

Ordering and failure: an unknown id, a failed `insertBefore` or a decode error stops the
batch, marks `resyncing`, sends `{type:"resync", reason}`, and discards the rest. Applying
a half-batch is worse than re-sending a snapshot.

### 6.1 Event delegation

The renderer's rule is load-bearing: "a host gives each event to the innermost element with
a handler for it, and only that one". The client must reproduce that rule exactly.

- Bubbling events (`click`, `input`, `change`, `submit`, `keydown`, `keyup`, pointer and
  mouse families, `paste`, `compositionend`, `selectionchange`, and the rest of
  `html/internal/ownEvents.ts`'s `bubblingEvents`): one listener per event name on the
  container, bubble phase. On event: walk from `event.target` up to the container; the
  first node whose `events` record names this event wins; forward and stop. If none, drop.
  O(depth), independent of tree size.
- Non-bubbling events (`html/internal/ownEvents.ts`: `focus`, `blur`, `pointerenter`,
  `pointerleave`, `scroll`, `toggle`, `load`, `error`, `close`, `cancel`): attach a
  capture listener on the container, which sees them on the way down, and apply the same
  walk. `pointerenter`/`pointerleave` fire per element and cannot be observed this way;
  those two attach directly to the node when named. Document the difference.
- A node with no record for the event is transparent: the walk continues to its parent,
  matching the browser host.

**Status, as shipped.** `src/liveview/client/Applier.ts` attaches a listener per node per `events`
op. That has two consequences the browser host does not have: repeated `events` ops
accumulate listeners, so one interaction sends several identical messages; and a bubbling
event on a nested element whose ancestor also has a handler sends one message per
handler-bearing ancestor, so both handlers run. The browser host gives the event to the
innermost handler only. Fix by delegating at the root as above, or by calling
`stopPropagation()` after the first forward.

### 6.2 Payload construction

Payload shapes are the ones the browser host builds in `html/internal/payload.ts`. The
client ports that switch and drops what cannot cross:

| Event                                                 | Payload                                                                      | Wire change                                  |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------- |
| click, dblclick, contextmenu, mousedown/up, pointer*  | `{button,x,y,shiftKey,altKey,ctrlKey,metaKey,pointerId,pointerType}`         | none                                         |
| keydown, keyup                                        | `{key,code,modifiers,composing,repeat,editable,selectionStart,selectionEnd}` | none                                         |
| input, change                                         | `{value,checked,files,composing,inputType,selectionStart,selectionEnd}`      | `files` becomes `[]`                         |
| compositionend                                        | `{value}`                                                                    | none                                         |
| selectionchange                                       | `{selectionStart,selectionEnd}`                                              | none                                         |
| paste                                                 | `{text,files}`                                                               | `files` becomes `[]`                         |
| submit                                                | `{fields,entries}`                                                           | none (already file-free)                     |
| toggle                                                | `{open,newState,oldState}`                                                   | none                                         |
| close, cancel, scroll, focus, blur, focusin, focusout | as the browser host builds them                                              | `within`/`focusVisible` computed client-side |
| any other                                             | `{}`                                                                         | none                                         |

The modifier flags are whatever `modifiers(event)` produces; the implementer should read
that helper rather than guess.

**Parity is a rule, not an approximation.** A component must observe the same payload on the
live host and on the browser host, or "the same component runs on either" is false. The
current applier sends `Object.fromEntries(new FormData(form))` for `submit`, a flat record,
where the documented `SubmitPayload` is `{ fields, entries }`. A handler written against the
docs then reads `fields === undefined` and its effect is skipped without an error: the
shipped demo's Add Note button does nothing in a browser, while a hand-written driver
sending the documented shape works. Port `payloadFrom` exactly, and let the differential test
in §11 catch the next one.

### 6.3 `preventDefault`, decided honestly

The server decides whether a handler produces a message, so the client cannot know before
the round trip. Three rules, and one accepted gap:

1. `EventOptions.preventDefault === "always"` → the client always prevents. No round trip
   needed.
2. `preventDefault === true` and the handler value is a **message** (not a function) → the
   client always prevents, because a message always prevents.
3. `preventDefault === true` and the handler is a **function** → the outcome depends on the
   payload. The client does not prevent. The server records a `SyncDefault` diagnostic in
   development at mount time.
4. `submit` always prevents on the client. The browser host already prevents the browser's
   own submission unconditionally, so this is not a divergence.

The `events` op carries the result as a boolean per event name:
`preventDefault[name] = true` for cases 1, 2 and 4, `false` for case 3. The server derives
it when it builds the op, and it must inspect the handler value, not only the options:

```ts
// A layered handler is the opaque value a headless component adds to an element; its
// outcome is only known after `~fire`, so it is deferred like a function.
const isDeferred = (handler: unknown): boolean =>
	typeof handler === 'function' ||
	(handler as { '~fire'?: unknown } | undefined)?.['~fire'] !== undefined

const mustPrevent = (options, handler, event) =>
	event === 'submit' ||
	options.preventDefault === 'always' ||
	(options.preventDefault === true && !isDeferred(handler))
```

**Divergence to fix in `src/liveview/server/Host.ts`.** The current derivation is:

```ts
preventDefault[name] =
	options[name]?.preventDefault === true || options[name]?.preventDefault === 'always'
```

That over-prevents case 3: a function handler with `preventDefault: true` that returns
`undefined` should let the default happen (the docs are explicit: "A handler that returns
`undefined` leaves the event alone"), and a layered handler is in the same position. It
also misses `submit`, which the browser host always prevents. Both are small fixes, but the
first one turns a Cancel button that conditionally cancels into one that always cancels.

Case 3 is the residual gap. The served page can warn about it at build time, before a user
meets it, because the server knows at mount which handlers are deferred with
`preventDefault: true`. In development, log the node id, the event and the component path
as a `SyncDefault` diagnostic.

### 6.4 Local echo and pending edits

A round trip per keystroke is unusable above about 30 ms RTT. The design cannot rely on the
server's `setProp(value)` to make typing feel right, so the client must echo locally and
then reconcile. This is not an optimisation; it is the difference between a usable form and
a laggy one.

Rules:

1. On `input` or `change` for an editable target, the DOM already holds the typed value. Do
   not re-set it.
2. Before forwarding, record the value (and `checked`) in a per-node, per-property queue.
3. On `setProp(value|checked)`, if the incoming value is in that property's queue, it is an
   acknowledgment of something the user already sees: drop the queue up to and including
   it, and skip the write. Skipping matters because assigning `input.value` rewinds the
   caret even when the text is identical.
4. If the incoming value is **not** in the queue, it is a server-side change or a rejection
   (a transform, a validation reset, another control's Command). Apply it, and restore the
   caret with `selectionStart` clamped to the new length.
5. A removed node drops its queue entries.

The queue is what keeps rapid keystrokes ordered. Answers carry cumulative values, so the
answer to keystroke 3 may arrive after keystroke 5 was sent; matching against the queue
identifies it as stale and drops it instead of applying it as a correction.

IME: do not forward `input` while the payload says `composing: true`. The final
non-composing `input` carries the committed text, so nothing is lost and no round trip is
spent on intermediate composition states.

This is client policy rather than protocol, so it is behind `?echo=0` for measurement, with
echo on by default.

**Measured** at 100 ms RTT (a 50 ms-per-way proxy), typing `hello world` at 30 ms intervals:
with echo the field holds exactly `hello world` and the caret stays at the end; with
`?echo=0` it holds `helwd`, six characters lost, because each answer rewinds the field before
the next keystroke appends to it. That is the §12 typing criterion, passing with echo and
failing without.

## 7. The event path, and why messages do not cross

The brief asks for "Schema-serialized `UiSchema.TaggedEnum` messages client to server". In
a Host-op design that is not the path, and the contradiction is worth stating plainly:

- A `UiSchema.TaggedEnum` message is constructed **on the server** from an opaque handler
  and a payload: `inst.message(handler, () => payload)` then `Kernel.send(inst, message,
  event)`. The client has no handler and therefore no message to send.
- What crosses is the event name, the node id and a plain payload. That is strictly less
  information, which is the point: the client cannot invent a message the server's own
  handlers would not produce from that payload.

So the boundary schema is the **payload codec**, not the message union. `UiSchema` still
matters on the server, where messages live; it is not the wire format.

Chain, once, for the record:

```
client: target el -> walk to node 42 -> {type:"event", target:42, event:"click", payload}
server: events.get(42).handlers["click"], dispatch
        dispatch -> inst.message(handler, () => payload) -> Kernel.send
```

### 7.1 Schema status (a real gap)

`View.Handler` is opaque, and `on(event, handler)` attaches no payload schema. Payload
shapes are a convention of the `html` vocabulary (`payloadOf`). So the client codec must be
a hand-written table matching the table in §6.2, and the server must treat every payload as
untrusted.

The clean upstream fix is a payload `Schema` on `on()` (for example
`on("input", h, { payload: InputPayload })`), which would give one codec per event and a
decode failure instead of a malformed payload. That is an Effect-TS/ui change, not this
spike's. Until then: decode defensively on the server, reject the frame on a shape error,
and log it in dev.

### 7.2 The event table

The event table carries everything the client needs about handlers, and nothing else:

```ts
type EventTable = Array<
	[id: number, names: string[], preventDefault: Record<string, boolean>]
>
```

In v0 it rides in the page (`__lv.events`) because `ready` cannot carry a payload; in v1 it
rides in `welcome`. An `events` op replaces a node's record wholesale, so the adoption copy
and later patches cannot disagree.

The adoption copy is not optional. Without it, a node that already had a handler at first
paint would have no client record until something re-rendered it, and the first click on it
would be lost.

### 7.3 Untrusted input

- A node id is only valid inside its session. An event naming an id the session does not
  know is dropped and counted; it is a client bug or an attack.
- Payloads are untrusted. Handlers validate; the protocol does not add a second validation
  layer that pretends to be a security boundary.
- Cap `payload` size (64 KiB) and event rate per session. Exceeding either closes the
  socket with a `bye`.

## 8. Reconnection and restore

### 8.1 Handshake

```
client → hello {session, render, seq: lastSeq, gen}
server → welcome {session, seq, mode: "resume"|"reset", gen, events}
         [ops | snapshot]
```

- `session: null` with a valid `render` token resumes the paused SSR tree (no reset).
- `session` known and `seq` within the retained history → `resume`, then the missing
  patches.
- Anything else → `reset`, then `snapshot` (the client clears the container first).

### 8.2 History

v1 keeps the last `K = 64` `ops` frames per session in a ring buffer. If `lastSeq` is older
than the buffer, send a snapshot. This is an optimisation, not a correctness requirement: a
snapshot is always allowed. v0 has no buffer and no `seq`, so a v0 reconnect can only be a
fresh session; do not pretend otherwise in v0.

### 8.3 Idle, close, server restart

- Idle TTL: 5 minutes without a frame closes the session, closes its `Scope`, and drops
  its tree. `bye {reason:"idle"}` precedes it.
- Tab close: `bye`, same path.
- Server restart: sessions are gone. A reconnecting client gets `reset` + `snapshot`, and
  the app re-runs `init`. Local UI state (scroll, focus, open dialogs) is lost; document
  it.
- Durable sessions (survive deploy) are out of scope for v0. The seam is `Cluster` for
  placement and `EventLog`/`Workflow` for durable state; name it, do not build it.

### 8.4 Heartbeat

`ping` every 25 s; the server closes a socket silent for 60 s. Needed because a proxy may
keep a dead socket open, and a dead socket means a frozen UI.

## 9. Security

- Nothing in a frame may contain model data, a handler, a Layer, a token or a path that
  reveals server structure. The node id is opaque.
- The session id is a capability. It travels in `sessionStorage` and in the WebSocket
  handshake, never in a URL, referrer or log line.
- WebSocket upgrade checks `Origin` against the app origin, and the session id must be
  unguessable (128 bits). There is no cookie, so cross-site requests cannot ride a session,
  but the origin check stays.
- A session is single-connection. A second `hello` for the same session replaces the first
  with `bye {reason:"replaced"}`, so two browsers never apply ops to one tree.
- Ops are server-authored, but a compromised server is out of scope; the client never
  `eval`s and never trusts a tag name it did not receive from `create`.

## 10. Failure modes

| Failure                             | Detection                                        | Response                                                                                                            |
| ----------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Unknown id in an op                 | client lookup miss                               | stop batch, `resync {reason:"unknown-id"}`, server sends snapshot                                                   |
| Sequence gap (v1)                   | `seq !== lastSeq + 1`                            | `resync {reason:"gap"}`                                                                                             |
| Apply error (bad prop, insert miss) | exception in apply                               | stop batch, `resync {reason:"apply-error"}`                                                                         |
| Slow client, unacked backlog        | unacked frames > 8 or op bytes > 256 KiB         | drop queued frames, send snapshot at next commit                                                                    |
| SSR generation mismatch             | `ready.seq !== __lv.gen`, or `hello.gen !== seq` | `reset` + snapshot                                                                                                  |
| Session expired                     | unknown session                                  | `reset` + snapshot (fresh tree)                                                                                     |
| Handler fails                       | `dispatch` returns false or the instance's cause | the host's normal error rendering; a fatal render failure sends `error {fatal:true}` and closes                     |
| Malformed payload                   | `decodePayload` fails                            | drop the frame, log it, keep the tree: validation happens before dispatch, so a bad shape can never reach a handler |
| Fatal server render                 | tree failed to build                             | `error`, client shows the last DOM and stops                                                                        |

Server-render failures already have a representation: `Renderer.ServerFailure` and the
mount's `fallback`. The wire host should render the fallback into the op stream, not invent
a parallel error UI.

### 10.1 Root crash: restart, do not freeze

`Root.model()` is documented as `undefined` "before `init` or after a crash", so the session
may use it as the crash signal; that is API-sanctioned, not a heuristic. What to do next is
the design question.

A terminal "dead session" page is the wrong default: the Model is lost either way, so a
restart is strictly better for the user and reuses the recovery path that reconnect needs.

- **Restart in the same host.** Close the dead mount's `Scope`, mount again, keep the host
  and its id counter. Do **not** reset ids: a late event from the dead tree must resolve to
  nothing, not to a new node that happens to hold an old id. That is the same rule as §3.
- **Send `reset { reason: "crashed" }`**, then the new tree's ops. The client drops its node
  map, clears the container, and continues. One recovery frame beats two.
- **Budget the restarts.** A deterministic defect would loop: allow three in 60 s, then send
  `error { fatal: true }` and close. The client's dead-session message is the outcome after
  the budget, not the first response.
- **Record the cause.** Keep it server-side for logs and DevTools. `Root` has no accessor for
  it today; a `caused()` or an `Effect<Cause>` would remove the poll-after-every-dispatch,
  and the mount `fallback` arguably should render a root update defect in the first place.
  Record both as notes in this repository; do not file them upstream unless the owner asks.

If v0 keeps only the terminal frame, name it `reset` anyway. A frame called `crashed`
encodes a UX decision into the protocol, and the next recovery case will need the same
primitive under a different name.

## 11. Verification

The op log is a data structure, which makes this cheap to prove.

1. **Recording host.** A host that records structured ops (the test host already records
   strings in `operations`). Assert exact op arrays for a counter, a text update, a
   reorder, and an insert/remove pair.
2. **Differential DOM.** Mount the same component on `BrowserHost` in happy-dom, and on the
   wire host with the client applier in another happy-dom document. Compare normalized
   `outerHTML` after each of a sequence of interactions. This is the strongest single
   check, and it catches every encoding mistake at once.
3. **Fuzz.** Generate random insert/remove/move sequences, apply to both sides, compare.
   Node-range computation is where the renderer is subtle, so this test earns its keep.
4. **Event round trip.** Fire a DOM event through the client applier; assert the server's
   `dispatch` received the exact payload from §6.2, and that the message reached `update`.
5. **Sequence.** Reconnect at each of the last K sequences; assert resume equals snapshot.
6. **Bytes.** Measure the patch size for a one-text change, a 100-row list update, and a
   form submit. The numbers feed the kill criteria.
7. **Typing.** With a throttled 100 ms RTT link, type ten characters into a controlled input
   and assert the final text, the caret position and the number of frames. Run it with
   pending-edit echo on and off, and record both.
8. **Payload parity.** Drive one interaction through `BrowserHost` and through the live
   client, and compare the resulting **Models**, not the DOM. A payload shape difference is
   invisible in a DOM diff when the handler reads an absent field and quietly does nothing,
   which is exactly the failure that shipped once already.

Tests 2 and 3 belong to the implementation track. Test 1's op-array fixtures are contract
artifacts and can live beside this document.

## 12. Kill criteria

Stop and report rather than work around, when any of these is true:

1. **Granularity.** One text change costs more than 500 bytes on the wire, or a 100-row
   list update more than 20 KiB. The op model is then not better than an HTML diff, and
   the design should change to one before continuing.
2. **Latency.** p50 click → paint above 100 ms on localhost, or the interaction feels worse
   than a full-page swap on a 50 ms RTT link. Then the round-trip model has no user-visible
   win over a request per navigation.
3. **Handler resolution.** The client cannot resolve the innermost handler in O(depth)
   without per-node listeners for bubbling events. If the rule needs per-node bookkeeping
   that grows with the tree, the delegation design is wrong.
4. **`preventDefault`.** More than five event sites in the demo app need synchronous
   `preventDefault` on a function handler. That is the case the design cannot serve; the
   fix is an upstream `EventOptions`/`Schema` change, and the spike waits for it.
5. **Mounts.** The demo needs `onMount`, refs, `HtmlCommand.focus`, canvas, drag and drop,
   or file upload. `runsMounts: false` cannot serve those, and a fake node for mounts is a
   parallel path, not a fix. Decide explicitly: drop the feature from the demo, or stop.
6. **The seam leaks.** Implementing the public `Renderer.Host` requires importing
   `internal/kernel.ts`, `#dev`, or patching `bridge()`. That is a wall; report it, do not
   reach through.
7. **SSR is a loss.** More than one reset per load in ordinary navigation, or adoption
   fails on more than 10% of renders. Drop SSR from v0 and ship a client-only first paint
   rather than ship a reset.
8. **Multi-tab.** Two tabs cannot be isolated without changing `Renderer.mount` or the
   Router. Isolation is a requirement (§8); a shared tree across tabs is a correctness bug,
   not a limitation.
9. **Typing.** At 100 ms RTT, typing ten characters into a controlled input loses no
   character, reorders none, and jumps no caret, with pending-edit echo on. If it does not,
   the interaction model is wrong and no protocol polish fixes it. This is the criterion
   that decides whether the app is an intranet tool or a general one.

Two non-criteria, so they are not mistaken for blockers: the client is not tiny (a few
hundred lines is expected), and the protocol is not stable (v0 has one version number and
no compatibility promises).

### 12.1 Measurements so far

Headless Chromium 156 over raw CDP against the demo on `:8787`; 30 clicks; a TCP delay proxy
(25 ms each way) for the RTT run; bytes are UTF-8 WebSocket payloads recorded by wrapping
`WebSocket` in the page before the app loads.

| Measurement                          | Result                              |
| ------------------------------------ | ----------------------------------- |
| click → DOM update, localhost        | p50 1.3 ms, p95 2.2 ms              |
| click → DOM update, +50 ms RTT       | p50 51.9 ms, p95 54.0 ms            |
| one click, wire cost                 | 163 B out, 226 B in, one frame each |
| first content (initial ops)          | 3,291 B across 3 frames             |
| one submit with 100 rows in the list | 118 B out, 673 B in across 2 frames |
| 100 submits to grow the list to 100  | 929 ms total, about 9 ms each       |

The 100-row submit costs 673 B because the list is keyed: the renderer reuses the existing
`li` nodes and emits one create/text/insert trio. Without keys the same interaction would
re-create 100 rows. That is the strongest evidence so far that the op granularity is right
and that keying is load-bearing.

The 50 ms RTT result is essentially the RTT plus the localhost cost, so the server and
client work is negligible and the network dominates. A click at 52 ms is acceptable; typing
is the case where that stops being true.

| typing `hello world`, +100 ms RTT, echo on | exact text, caret at the end |
| typing `hello world`, +100 ms RTT, `?echo=0` | `helwd`, six characters lost |
| first content, SSR, localhost | 100 ms FCP, adopted at 102 ms |
| first content, SSR, +100 ms RTT | 172 ms FCP, adopted at 368 ms |
| SSR route time | 22 ms steady |
| click after adoption, +100 ms RTT | 103.8 ms |

The SSR route serialises once the commit generation stops moving, or at a 150 ms budget,
whichever comes first. The earlier fixed 150 ms sleep cost 116 ms of first paint (216 ms
FCP); quiescence keeps a fast query in the markup and lets a slow one paint its loading
state and patch, without paying the worst case every time. That is a product choice — data
complete versus paint fast — expressed as one mechanism instead of two.

The gap between FCP and interactive is the WebSocket handshake and the hello, which is
inherent to a server-owned tree: the page paints before it can accept input.

The gap between FCP and interactive is the WebSocket handshake and the hello, which is
inherent to a server-owned tree: the page paints before it can accept input.

Typing was the last open criterion, and it decides whether this is a general-purpose
interaction model or an intranet tool. Echo on passes it; echo off fails it by losing half
the keystrokes, which is what a naive implementation would ship.

## 13. Open decisions for the coordinator

1. **Public vs kernel seam.** Settled by `src/liveview/server/Host.ts`: it implements
   `Renderer.Host`, so the public seam holds and kill 6 is not triggered. Keep it that way.
2. **`ready` payload.** v0 needs `ready { seq, gen }` for the generation check in §5.3.
   Without it, SSR adoption cannot detect a stale tree. This is the smallest change that
   unblocks SSR; do it before the serializer.
3. **`Json` and `undefined`.** Decide now which transport is real (§4.4). If it stays
   `JSON.stringify`, the current `Json` type is fine but the encoder must drop unsupported
   values loudly. If it ever becomes `structuredClone` or binary, change the type first.
4. **SSR session pause.** Keeping the SSR tree paused for 60 s is the recommended path; the
   alternative is re-mount on `hello` and accept a reset. Pick based on memory measured on
   the demo.
5. **Head.** v0 applies `title` only. Meta, link and script tags need a client applier for
   the folded head object; decide whether that is in scope.
6. **Multi-tab policy.** One session per tab (`sessionStorage`) is recommended. A single
   session shared by tabs would need a broadcast channel and is a different protocol.
7. **Upstream asks**, to raise in `Effect-TS/ui` rather than work around:
   - a payload `Schema` on `on()` so the boundary codec is no longer conventional (§7.1);
   - an `EventOptions` form for payload-dependent default prevention (§6.3);
   - an SSR serializer or marker format that carries stable node ids, which would remove
     §5.1 from this design entirely.

## 14. v0 slice

What `src/` already has: the live host with `parentOf`/`nextOf`/`dispatchAt`/`roots`, the
v0 wire types, and a session module. What remains, in order:

1. Socket transport: `ready` on mount, `ops` per commit, `event`/`ping` inbound. No `seq`
   yet.
2. Client applier for `create`/`createText`/`setText`/`setAttr`/`insert`/`remove`, then
   `setProp`.
3. Events: delegation, payload codec, forwarding, `preventDefault`.
4. Controlled values (`value`, `checked`, `selected`, `open`), focus and caret
   preservation.
5. Form submit, full input/change/selection payloads.
6. SSR serializer and adoption, with `ready {seq, gen}` and `__lv.events`.
7. Only then v1: `hello`/`welcome`, `seq`, ring buffer, snapshot, heartbeat, TTL.
8. Bytes and latency measurements, for §12.

Exit for the whole spike: a page with a counter, a text input and a form submit, where each
interaction is one round trip, the model never reaches the client, and a reconnect resumes
the same tree.

## 15. What effect core already provides

Checked against the source of effect 4.1.x. This exists so
nobody builds a weaker version of a module that is already here.

| Need                                   | Core module                                                                                                                                               | Status                                                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Payload validation at the edge         | `Schema.decodeUnknownResult` over the shapes in `html/internal/payload.ts`                                                                                | **adopted**: `src/liveview/server/Payload.ts`, called from `session.ts`'s `receive`; a bad frame is dropped and logged, never dispatched |
| Restart budget                         | `persistence/RateLimiter`                                                                                                                                 | **adopted**: three restarts per 60 s, then `error { fatal: true }`                                                                       |
| Session registry with TTL and capacity | `RcMap.make({ lookup, idleTimeToLive, capacity })`                                                                                                        | later: it needs addressable sessions. A `WeakMap` keyed by socket is the honest shape until then                                         |
| Explicit session lifetime              | `Latch`                                                                                                                                                   | no: the mount's `Scope` is already the lifetime, and a second signal would only have to agree with it                                    |
| Op buffer with backpressure            | `Queue.bounded(n)`, `Stream.groupedWithin`                                                                                                                | later: v0 commits cannot outrun a loopback socket, and the driver measures bytes per frame                                               |
| Dispatch latency and op bytes          | `Metric.counter`, `Metric.timer`, `Metric.histogram`                                                                                                      | later: no exporter exists in the spike, so a metric would be unobservable. The driver's byte counts feed §12                             |
| Session ids                            | `crypto/` (`randomUUID`)                                                                                                                                  | when sessions get ids                                                                                                                    |
| Wire protocol, heartbeat, reconnect    | `rpc/`: `RpcServer.layerHttp({ protocol: "websocket" })`, `RpcClient.layerProtocolSocket({ pingInterval, pingTimeout, retryPolicy })`, `RpcSerialization` | v1 at the latest; this is §4.2 and §8 already implemented                                                                                |
| Session as an actor                    | `cluster/Entity.make(type, rpcs)` + `ClusterSchema`, `MessageStorage`                                                                                     | when a session must survive a process or a deploy                                                                                        |
| Op journal and replay                  | `eventlog/` (`EventJournal`, `EventLogRemote`, encryption)                                                                                                | when the ring buffer needs durability                                                                                                    |
| Session fiber lifecycle                | `FiberMap` / `FiberSet`                                                                                                                                   | alongside `RcMap` if one key owns several fibers                                                                                         |
| Multi-tab broadcast                    | `PubSub`                                                                                                                                                  | when two connections may watch one session                                                                                               |

Not applicable, recorded so the question does not reopen: `JsonPatch`/`Differ` (we patch
DOM, not state), `encoding/Sse` (a transport alternative, not a need), `AtomRpc` (targets a
client that runs atoms, and ours deliberately does not).

The rule: v0 stays on Bun's native WebSocket because a 79-byte event frame does not justify
rewriting the server around `HttpServer`/`Socket`. v1 does not get hand-built; it becomes
`rpc/`, and durability becomes `cluster/Entity`.
