/**
 * The LiveView client: a patch applier, not an Effect UI runtime. The client
 * never runs components — it maintains node-id → DOM-node state, applies the
 * server's Host ops to real DOM, and forwards DOM events to the server with
 * the target node id. Handlers never exist client-side; the server resolves
 * them (innermost handler wins) and answers with the next op batch.
 */
import type { Registry } from '../LiveMount.ts'
import type { Command, Frame, Json, MountEntry, Op, WireMessage } from '../Wire.ts'
import { NodeIds } from './NodeIds.ts'
import { fieldState, noteKey, payloadOf, type PointerType } from './Payload.ts'
import { isMountOp, Widgets } from './Widgets.ts'

/** What the SSR page embeds: the generation the markup was rendered at, and
 * the handler table the markup cannot carry. */
interface PageBootstrap {
	readonly session?: string | undefined
	/** The name this page joins as; the server turns it into the root's props. */
	readonly user?: string | undefined
	/** The server's container id: a matched hello discards the buffered `ready`. */
	readonly root: number
	readonly gen: number
	readonly events: ReadonlyArray<
		readonly [id: number, preventDefault: Readonly<Record<string, boolean>>]
	>
	/** The live mount instances, started after adoption. */
	readonly mounts?: ReadonlyArray<MountEntry> | undefined
	/** Commands recorded before this page connected, run after adoption. */
	readonly commands?: ReadonlyArray<Op> | undefined
}

declare global {
	interface Window {
		__lv?: PageBootstrap
	}
}

const JSON_SAFE = (value: unknown): boolean => {
	try {
		JSON.stringify(value)
		return true
	} catch {
		return false
	}
}

export class LiveClient {
	private readonly nodes = new NodeIds<globalThis.Node>()
	private readonly preventDefault = new Map<number, Readonly<Record<string, boolean>>>()
	/** The event names each node listens for: repeated `events` ops must not
	 * stack duplicates, or a browser sends one message per repeat. */
	private readonly listening = new Map<number, Map<string, EventListener>>()
	/** Local echo (spec 6.4). While an edit is unacknowledged, a server write of a
	 * value the user already typed must not be applied: at any RTT above a few
	 * milliseconds it rewinds the field and loses keystrokes. `?echo=0` turns it
	 * off, so the difference can be measured. */
	private readonly echo =
		new URLSearchParams(globalThis.location?.search ?? '').get('echo') !== '0'
	/** Reconnect state: the last sequence applied, and whether to keep trying.
	 * The server resumes from `seq`, so the client must not resend a hello with
	 * a stale sequence or the replay would duplicate ops. */
	private socket: WebSocket | undefined
	private lastSeq = 0
	private stopped = false
	private retries = 0
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined
	/** Events fired between first paint and an open socket. Dropping them would
	 * make the page look interactive before it is, and lose the first click. */
	private readonly outbox: Array<string> = []
	/** Per node and property, the values this client sent and has not seen
	 * acknowledged. Keyed `${id}:${prop}` so `value` and `checked` never mix. */
	private readonly pending = new Map<string, Array<unknown>>()
	/** Whether the page's markup has been mapped to ids. */
	private adopted = false
	private readonly widgets: Widgets<globalThis.Node>

	constructor(
		private readonly url: string,
		mounts: Registry,
	) {
		this.widgets = new Widgets(
			mounts,
			(message) => this.send(JSON.stringify(message)),
			(message, cause) => console.error(`liveview: ${message}`, cause ?? ''),
		)
	}

	start(): void {
		// A matched hello discards the buffered `ready`, so adopt from the page
		// before asking: otherwise the first patch would address nodes the client
		// never mapped.
		const bootstrap = window.__lv
		if (bootstrap !== undefined && !this.adopted) {
			this.adoptPage(bootstrap.root)
		}
		this.connect()
	}

	/** Opens (or reopens) the socket. The session id lives in the URL, so a
	 * reconnect lands on the same entity; `seq` tells it what was already seen. */
	private connect(): void {
		const socket = new WebSocket(this.url)
		this.socket = socket
		socket.addEventListener('open', () => {
			this.retries = 0
			socket.send(
				JSON.stringify({
					type: 'hello',
					gen: window.__lv?.gen ?? 0,
					seq: this.lastSeq,
					...(window.__lv?.user === undefined ? {} : { user: window.__lv.user }),
				}),
			)
			for (const message of this.outbox.splice(0)) socket.send(message)
		})
		socket.addEventListener('message', (message) => {
			const frame = JSON.parse(message.data) as Frame
			if (frame.type === 'ready') {
				this.containerId = frame.root
				if (!this.adopted) {
					// With SSR the page already holds the nodes; adopt them and tell the
					// server which generation they came from. Without it, only the
					// container exists and the ops build the rest.
					if (window.__lv !== undefined) this.adoptPage(frame.root)
					else {
						this.adoptRoot(frame.root)
						this.adopted = true
					}
				}
			}
			if (frame.type === 'ops') this.apply(frame.ops)
			if (frame.type === 'reset') this.resetTree()
			if (frame.type === 'error') {
				this.stopped = true
				this.showDead()
			}
			if (frame.type === 'bye') this.stopped = true
			if (frame.seq !== undefined && frame.seq > this.lastSeq) {
				this.lastSeq = frame.seq
			}
		})
		socket.addEventListener('close', () => {
			this.widgets.disconnected()
			if (!this.stopped) this.scheduleReconnect()
		})
	}

	/** Retries with a capped backoff. A replaced session (`bye`) or a fatal
	 * error stops for good; a dropped socket does not. */
	private scheduleReconnect(): void {
		if (this.reconnectTimer !== undefined) return
		const delay = Math.min(250 * 2 ** this.retries, 5_000)
		this.retries++
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined
			if (!this.stopped) this.connect()
		}, delay)
	}

	/** A fresh tree: drop every id except the container, clear the container,
	 * and rebuild from the ops that follow. */
	private resetTree(): void {
		this.widgets.stopAll()
		const root = document.getElementById('app')
		if (root !== null) root.replaceChildren()
		this.nodes.clear()
		if (root !== null) this.nodes.bind(this.containerId, root)
		this.preventDefault.clear()
		this.listening.clear()
		this.pending.clear()
	}

	/** The session exceeded its restart budget; the socket closes next. */
	private showDead(): void {
		this.widgets.stopAll()
		const root = document.getElementById('app')
		if (root === null) return
		root.replaceChildren()
		const note = document.createElement('p')
		note.className = 'lv-failed'
		note.textContent = 'The view could not stay up — reload to start a new session.'
		root.appendChild(note)
	}

	private containerId = 0

	/** Adopts the server's first paint: map ids, rebuild text nodes, attach the
	 * handlers the markup could not carry. */
	private adoptPage(root: number): void {
		this.adoptRoot(root)
		for (const element of document.querySelectorAll<HTMLElement>('[data-lv]')) {
			const id = Number(element.dataset.lv)
			if (!Number.isNaN(id)) this.nodes.bind(id, element)
		}
		const container = document.getElementById('app') ?? document.body
		const walker = document.createTreeWalker(container, NodeFilter.SHOW_COMMENT)
		const markers: Array<Comment> = []
		for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
			if (/^lv:\d+$/.test((node as Comment).data)) markers.push(node as Comment)
		}
		for (const marker of markers) {
			const id = Number(marker.data.slice(3))
			const following = marker.nextSibling
			// An empty text node leaves no node in HTML, so create it where it
			// belongs; otherwise a later setText would address nothing.
			const text =
				following !== null && following.nodeType === Node.TEXT_NODE
					? following
					: marker.parentNode?.insertBefore(
							document.createTextNode(''),
							marker.nextSibling,
						)
			if (text !== undefined && text !== null) this.nodes.bind(id, text)
			marker.remove()
		}
		for (const [id, prevent] of window.__lv?.events ?? []) {
			this.preventDefault.set(id, prevent)
			const node = this.nodes.node(id)
			if (node instanceof Element) this.listen(id, node as HTMLElement, prevent)
		}
		this.adopted = true
		for (const [mid, id, name, args, seq] of window.__lv?.mounts ?? []) {
			this.applyOp({ op: 'mount', mid, id, name, args, seq })
		}
		this.apply(window.__lv?.commands ?? [])
	}

	/** Registers the client's own root element under the server's container id. */
	private adoptRoot(id: number): void {
		this.containerId = id
		const root = document.getElementById('app')
		if (root !== null) this.nodes.bind(id, root)
	}

	private apply(ops: ReadonlyArray<Op>): void {
		for (const op of ops) this.applyOp(op)
	}

	private applyOp(op: Op): void {
		if (isMountOp(op)) return this.widgets.apply(op, (id) => this.nodes.node(id))
		switch (op.op) {
			case 'create': {
				const node = document.createElement(op.tag)
				node.dataset.lv = String(op.id)
				this.nodes.bind(op.id, node)
				break
			}
			case 'createText': {
				this.nodes.bind(op.id, document.createTextNode(op.text))
				break
			}
			case 'setText': {
				const node = this.nodes.node(op.id)
				if (node !== undefined && node.nodeType === Node.TEXT_NODE) {
					node.textContent = op.text
				}
				break
			}
			case 'setAttr': {
				const node = this.nodes.node(op.id)
				if (node instanceof Element) {
					if (op.value === null) node.removeAttribute(op.name)
					else node.setAttribute(op.name, op.value)
				}
				break
			}
			case 'setProp': {
				const node = this.nodes.node(op.id)
				if (node === undefined || !JSON_SAFE(op.value)) break
				if (
					this.echo &&
					(op.name === 'value' || op.name === 'checked') &&
					this.suppressEcho(op.id, op.name, op.value)
				) {
					break
				}
				this.writeProp(node, op.name, op.value)
				break
			}
			case 'insert': {
				const parent = this.nodes.node(op.parent)
				const node = this.nodes.node(op.id)
				const before = op.before === null ? null : this.nodes.node(op.before)
				if (parent !== undefined && node !== undefined) {
					parent.insertBefore(node, before ?? null)
				}
				break
			}
			case 'remove': {
				const node = this.nodes.node(op.id)
				if (node !== undefined) {
					// Same pruning rule as the server: drop the subtree from the id
					// maps so no late event or patch touches a detached node.
					const forgotten = this.nodes.forget(node)
					this.widgets.stopOn(forgotten)
					for (const id of forgotten) {
						this.preventDefault.delete(id)
						this.listening.delete(id)
						this.pending.delete(id + ':value')
						this.pending.delete(id + ':checked')
					}
					node.parentNode?.removeChild(node)
				}
				break
			}
			case 'events': {
				const node = this.nodes.node(op.id)
				this.preventDefault.set(op.id, op.preventDefault)
				if (node instanceof Element) {
					this.listen(op.id, node as HTMLElement, op.preventDefault)
				}
				break
			}
			case 'command': {
				const node = this.nodes.node(op.id)
				// Effect UI's commands take an HTML or an SVG element.
				if (node instanceof HTMLElement || node instanceof SVGElement) {
					runCommand(node, op.name, op.options)
				}
				break
			}
		}
	}

	/** Attaches one listener per (node, event name) and removes listeners dropped
	 * by a newer `events` op. */
	private listen(
		id: number,
		node: HTMLElement,
		prevent: Readonly<Record<string, boolean>>,
	): void {
		const handlers = this.listening.get(id) ?? new Map<string, EventListener>()
		this.listening.set(id, handlers)
		const next = new Set(Object.keys(prevent))
		for (const [name, handler] of handlers) {
			if (next.has(name)) continue
			node.removeEventListener(name, handler)
			handlers.delete(name)
		}
		for (const name of next) {
			if (handlers.has(name)) continue
			const handler: EventListener = (event) => {
				if (name === 'keydown' || name === 'keyup') noteKey(event)
				if (name === 'pointerdown') {
					fieldState.lastPointer =
						((event as PointerEvent).pointerType as PointerType) ?? ''
				}
				this.forward(node, name, event)
			}
			handlers.set(name, handler)
			node.addEventListener(name, handler)
		}
		if (handlers.size === 0) this.listening.delete(id)
	}

	private forward(node: HTMLElement, name: string, event: Event): void {
		const id = Number(node.dataset.lv)
		if (Number.isNaN(id)) return
		if (this.preventDefault.get(id)?.[name] === true) event.preventDefault()
		// The browser host gives an event to the innermost handler only. Per-node
		// listeners would fire one message per handler-bearing ancestor, so the
		// first (innermost) forward stops the bubbling.
		event.stopPropagation()
		const target = event.target ?? node
		const targetId =
			target instanceof Element ? Number((target as HTMLElement).dataset.lv) : id
		const targetIdSafe = Number.isNaN(targetId) ? id : targetId
		const payload = payloadOf(name, event, target, node)
		// IME: skip intermediate composition input. The final non-composing `input`
		// carries the committed text, so nothing is lost and no round trip is spent
		// on states the user never intended (spec 6.4).
		if (
			name === 'input' &&
			typeof payload === 'object' &&
			payload !== null &&
			(payload as { composing?: boolean }).composing === true
		) {
			return
		}
		if (this.echo && (name === 'input' || name === 'change')) {
			const control = payload as { value?: unknown; checked?: unknown } | null
			if (typeof control?.value === 'string') {
				this.rememberEdit(targetIdSafe, 'value', control.value)
			}
			if (typeof control?.checked === 'boolean') {
				this.rememberEdit(targetIdSafe, 'checked', control.checked)
			}
		}
		const message: WireMessage = {
			type: 'event',
			target: targetIdSafe,
			event: name,
			payload,
		}
		if (!JSON_SAFE(message.payload)) return
		this.send(JSON.stringify(message))
	}

	/** Sends now, or queues for the next socket; false when the queue is full. */
	private send(wire: string): boolean {
		if (this.socket?.readyState === WebSocket.OPEN) {
			this.socket.send(wire)
			return true
		}
		if (this.outbox.length >= 64) return false
		// The page paints before the socket opens, and a dropped socket
		// reconnects; a click or a widget's result still counts.
		this.outbox.push(wire)
		return true
	}

	/** Records an edit, so its echo is skipped when the server answers. */
	private rememberEdit(id: number, prop: string, value: unknown): void {
		const key = `${id}:${prop}`
		const sent = this.pending.get(key)
		if (sent === undefined) this.pending.set(key, [value])
		else {
			sent.push(value)
			// A field whose answer never arrives must not suppress forever.
			if (sent.length > 32) sent.splice(0, sent.length - 32)
		}
	}

	/** True when the write is the server acknowledging a value we already show.
	 * Dropping the oldest entries up to the match keeps rapid keystrokes ordered:
	 * an answer to an older keystroke is stale, not a correction. */
	private suppressEcho(id: number, prop: string, value: unknown): boolean {
		const key = `${id}:${prop}`
		const typed = this.pending.get(key)
		if (typed === undefined) return false
		const at = typed.indexOf(value)
		if (at === -1) {
			// Not one of ours: a server-side change or a rejection. Apply it.
			this.pending.delete(key)
			return false
		}
		typed.splice(0, at + 1)
		if (typed.length === 0) this.pending.delete(key)
		return true
	}

	/** Sets a property, keeping the caret where the user left it when the write
	 * lands in the field they are typing in. */
	private writeProp(node: globalThis.Node, name: string, value: unknown): void {
		const field = node as HTMLInputElement
		const caret =
			name === 'value' &&
			document.activeElement === node &&
			typeof field.selectionStart === 'number'
				? field.selectionStart
				: null
		// @ts-expect-error a host decides what a property means (Renderer docs)
		;(node as Record<string, unknown>)[name] = value
		if (caret !== null) {
			const end = String(field.value ?? '').length
			field.setSelectionRange(Math.min(caret, end), Math.min(caret, end))
		}
	}
}

/** Performs an element command the server recorded (client-hooks.md §6), as
 * Effect UI's browser host does. `options` is `null` when the call had none. */
const runCommand = (
	element: HTMLElement | SVGElement,
	name: Command,
	options: Json,
): void => {
	switch (name) {
		case 'focus':
			return element.focus((options ?? undefined) as FocusOptions | undefined)
		case 'blur':
			return element.blur()
		case 'scrollIntoView':
			return element.scrollIntoView(
				(options ?? undefined) as ScrollIntoViewOptions | undefined,
			)
		case 'select': {
			const field = element as HTMLInputElement
			const range = options as { readonly start: number; readonly end?: number } | null
			try {
				if (range === null) field.select()
				else field.setSelectionRange(range.start, range.end ?? range.start)
			} catch {
				// Thrown by a type without a selection, such as `email`.
			}
			return
		}
	}
}
