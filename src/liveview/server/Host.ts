/**
 * The server-side LiveView host: an implementation of `Renderer.Host` whose
 * nodes are a real tree of `LiveNode` records kept for the session's lifetime.
 *
 * Unlike Effect UI's internal serverHost (a no-op phantom that keeps nothing),
 * this host keeps the tree so that:
 *  - every node operation is recorded as a wire `Op` and drained at `commit`
 *    (the kernel's batch boundary), and
 *  - incoming client events can be resolved to the innermost node holding a
 *    handler, the way a browser host resolves them from `composedPath`.
 *
 * Handlers themselves never travel: the client sends `{target, event,
 * payload}` and the server calls the stored `dispatch` locally.
 *
 * Node ids are monotonic per session and never reused. The container is id 1
 * and never travels: the client adopts its own root element with the id the
 * `ready` frame names.
 */
import type { Context } from 'effect'
import { Renderer, View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { Registry } from '../LiveMount.ts'
import type { Command, Frame, Json, Op } from '../Wire.ts'
import { makeMountTable, type MountTable } from './Mounts.ts'

export interface LiveNode {
	readonly id: number
	tag: string | undefined
	text: string | undefined
	attrs: Record<string, string | undefined>
	props: Record<string, unknown>
	children: Array<LiveNode>
	parent: LiveNode | undefined
	events:
		| {
				readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>
				readonly options: Readonly<Record<string, unknown>>
				readonly dispatch: Renderer.Dispatch
		  }
		| undefined
	/**
	 * What the client needs to reconstruct this node's event wiring: recorded
	 * at `setEvents` time so the snapshot derives the wire shape exactly once.
	 */
	wireEvents?:
		| {
				readonly eventOptions: Readonly<Record<string, unknown>>
				readonly preventDefault: Readonly<Record<string, boolean>>
		  }
		| undefined
}

export interface LiveHost {
	readonly host: Renderer.Host<LiveNode>
	/** The root the mount places into; `roots` are its children. */
	readonly container: LiveNode
	/** The full tree below the container, root first. */
	readonly roots: ReadonlyArray<LiveNode>
	/** Commit generation: the number of flushes emitted so far. */
	readonly generation: () => number
	/**
	 * The current tree as replayable ops with the existing ids: create/attrs/
	 * props/events per node, then its insert, then the children. A client that
	 * adopted the SSR DOM by id applies these after `reset` (skipping creates
	 * and inserts for ids it already mapped), so ids must not reset.
	 */
	readonly snapshot: () => ReadonlyArray<Op>
	/** `[node id, preventDefault record]` for every node with event wiring. */
	readonly eventsTable: () => ReadonlyArray<
		readonly [number, Readonly<Record<string, boolean>>]
	>
	/**
	 * Drops the current tree's node ids (the container and the id counter
	 * stay): a late event from a dead tree must resolve to nothing, not to a
	 * new node holding an old id. Used when the session restarts the mount.
	 */
	readonly dropTree: () => void
	/** Resolves a client event: innermost handler wins, like composedPath. */
	readonly dispatchAt: (targetId: number, event: string, payload: unknown) => boolean
	/** The live mount instances: results from the browser, and `__lv.mounts`. */
	readonly mounts: Pick<MountTable, 'result' | 'entries'>
	/** `Html.Host` for this tree: the commands a client can perform become ops. */
	readonly htmlHost: Context.Service.Shape<typeof Html.Host>
	/**
	 * Takes the commands recorded since the last take, before the session's
	 * first connection. A command is an act, not state, so no snapshot replays
	 * it: the page runs the ones it takes, and the first Join the rest.
	 */
	readonly takeEarlyCommands: () => ReadonlyArray<Op>
	/**
	 * Takes the rest and stops keeping them, at the first connection: from
	 * then on, frames carry every command.
	 */
	readonly endEarlyCommands: () => ReadonlyArray<Op>
}

/** The host emits frames without their sequence number: the entity
 * behaviour numbers them into the journal and the live queue. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type UnsequencedFrame = DistributiveOmit<Frame, 'seq'>

export const makeLiveHost = (
	emit: (frame: UnsequencedFrame) => void,
	registry: Registry = new Map(),
): LiveHost => {
	let nextId = 0
	const byId = new Map<number, LiveNode>()
	let buffer: Array<Op> = []
	/** Commit generation: how many frames have emitted. The SSR page embeds
	 * the generation at serialization; a hello that matches means the adopted
	 * DOM is current. */
	let generation = 0

	const record = (op: Op): void => {
		buffer.push(op)
	}

	const flush = (): void => {
		if (buffer.length === 0) return
		const ops = buffer
		buffer = []
		generation++
		emit({ type: 'ops', ops })
	}

	// Mount starts, mount ends and commands are recorded outside a render, after
	// the commit that would have carried them; they leave in a frame of their own.
	let flushQueued = false
	const flushSoon = (): void => {
		if (flushQueued) return
		flushQueued = true
		queueMicrotask(() => {
			flushQueued = false
			flush()
		})
	}

	const mounts = makeMountTable({ registry, record, flushSoon })

	let earlyCommands: Array<Op> | undefined = []
	const command =
		(name: Command) =>
		(element: globalThis.Element, options?: unknown): void => {
			const op: Op = {
				op: 'command',
				id: (element as unknown as LiveNode).id,
				name,
				options: jsonOf(options),
			}
			record(op)
			earlyCommands?.push(op)
			flushSoon()
		}
	const htmlHost: Context.Service.Shape<typeof Html.Host> = {
		focus: command('focus'),
		blur: command('blur'),
		scrollIntoView: command('scrollIntoView'),
		select: command('select'),
		measure: () => refuse('measure'),
		requestSubmit: () => refuse('requestSubmit'),
		showPicker: () => refuse('showPicker'),
	}

	const acquire = (node: LiveNode): LiveNode => {
		byId.set(node.id, node)
		return node
	}

	const makeNode = (
		node: Omit<LiveNode, 'id' | 'children' | 'parent' | 'wireEvents'>,
	): LiveNode =>
		acquire({
			...node,
			wireEvents: undefined,
			id: ++nextId,
			children: [],
			parent: undefined,
		})

	const container = makeNode({
		tag: '#container',
		text: undefined,
		attrs: {},
		props: {},
		events: undefined,
	})

	const indexOfBefore = (parent: LiveNode, ref: LiveNode | undefined): number =>
		ref === undefined || ref === null
			? parent.children.length
			: Math.max(0, parent.children.indexOf(ref))

	/** Removes a node and every descendant from the id map: a late event must
	 * never dispatch into a detached subtree. */
	const prune = (node: LiveNode): void => {
		byId.delete(node.id)
		for (const child of node.children) prune(child)
		node.children = []
	}

	const host: Renderer.Host<LiveNode> = {
		elements: [Html.name],
		controlled: new Set(['value', 'checked', 'selected', 'open']),
		runsMounts: mounts.runsMounts,

		createElement: (tag) => {
			const node = makeNode({
				tag,
				text: undefined,
				attrs: {},
				props: {},
				events: undefined,
			})
			record({ op: 'create', id: node.id, tag })
			return node
		},

		createText: (text) => {
			const node = makeNode({
				tag: undefined,
				text,
				attrs: {},
				props: {},
				events: undefined,
			})
			record({ op: 'createText', id: node.id, text })
			return node
		},
		setText: (node, text) => {
			node.text = text
			record({ op: 'setText', id: node.id, text })
		},

		setAttr: (node, name, value) => {
			node.attrs[name] = value
			record({
				op: 'setAttr',
				id: node.id,
				name,
				value: value ?? null,
			})
		},

		setProp: (node, name, value) => {
			node.props[name] = value
			record({ op: 'setProp', id: node.id, name, value: jsonOf(value) })
		},

		insertBefore: (parent, node, ref) => {
			if (node.parent === parent && ref === node) return
			const previous = node.parent
			if (previous !== undefined) {
				const prevIndex = previous.children.indexOf(node)
				if (prevIndex >= 0) previous.children.splice(prevIndex, 1)
			}
			const at = indexOfBefore(parent, ref)
			parent.children.splice(at, 0, node)
			node.parent = parent
			record({
				op: 'insert',
				parent: parent.id,
				id: node.id,
				before: ref === undefined || ref === null ? null : ref.id,
			})
		},

		remove: (node) => {
			const parent = node.parent
			if (parent !== undefined) {
				const index = parent.children.indexOf(node)
				if (index >= 0) parent.children.splice(index, 1)
			}
			node.parent = undefined
			prune(node)
			record({ op: 'remove', id: node.id })
		},

		parentOf: (node) => node.parent,
		nextOf: (node) => {
			const parent = node.parent
			if (parent === undefined) return undefined
			const index = parent.children.indexOf(node)
			return parent.children[index + 1]
		},

		setEvents: (node, handlers, dispatch, options) => {
			node.events = { handlers, options, dispatch }
			const names = Object.keys(handlers)
			// The client needs the event names (to listen) and enough of the
			// options to honor them locally (to preventDefault). Carried verbatim,
			// JSON-safe: EventOptions is an open type vocabulary packages extend.
			//
			// The default rule mirrors the browser host: `preventDefault: "always"`
			// prevents before dispatch; plain `true` lets the handler decide via
			// onMessage, so a deferred handler (a function or a layered part) that
			// returns undefined must NOT have its default swallowed client-side.
			// `submit` always cancels, as the browser host does.
			const eventOptions: Record<string, unknown> = {}
			const preventDefault: Record<string, boolean> = {}
			for (const name of names) {
				const option = options[name]
				const handler: unknown = handlers[name]
				const deferred =
					typeof handler === 'function' ||
					(handler as { readonly '~fire'?: unknown } | undefined)?.['~fire'] !== undefined
				eventOptions[name] = option ?? {}
				preventDefault[name] =
					name === 'submit' ||
					option?.preventDefault === 'always' ||
					(option?.preventDefault === true && !deferred)
			}
			record({
				op: 'events',
				id: node.id,
				eventOptions,
				preventDefault,
			})
			// Stored for the SSR snapshot and the events table, so the wire shape
			// is derived exactly once, here.
			node.wireEvents = { eventOptions, preventDefault }
		},

		commit: () => {
			mounts.commit()
			flush()
		},
	}

	const dispatchAt = (targetId: number, event: string, payload: unknown): boolean => {
		const target = byId.get(targetId)
		if (target === undefined) return false
		// Walk from the target up, innermost first, like composedPath: the
		// innermost node holding a handler for this event dispatches it.
		let current: LiveNode | undefined = target
		while (current !== undefined) {
			const events = current.events
			const handler = events?.handlers[event]
			if (events !== undefined && handler !== undefined) {
				// preventDefault ran on the client; the server-side onMessage hook
				// has nothing left to cancel.
				return events.dispatch(event, handler, payload)
			}
			current = current.parent
		}
		return false
	}

	return {
		host,
		container,
		get roots() {
			return container.children
		},
		generation: () => generation,
		snapshot: () => {
			const ops: Array<Op> = []
			const wireOf = (node: LiveNode): Op | undefined =>
				node.wireEvents === undefined
					? undefined
					: {
							op: 'events',
							id: node.id,
							eventOptions: node.wireEvents.eventOptions,
							preventDefault: node.wireEvents.preventDefault,
						}
			const walk = (node: LiveNode, parent: number): void => {
				if (node.tag !== undefined) {
					ops.push({ op: 'create', id: node.id, tag: node.tag })
				} else {
					ops.push({ op: 'createText', id: node.id, text: node.text ?? '' })
				}
				for (const [name, value] of Object.entries(node.attrs)) {
					ops.push({ op: 'setAttr', id: node.id, name, value: value ?? null })
				}
				for (const [name, value] of Object.entries(node.props)) {
					ops.push({ op: 'setProp', id: node.id, name, value: jsonOf(value) })
				}
				const events = wireOf(node)
				if (events !== undefined) ops.push(events)
				// Children replay in order, each appended after the one before.
				ops.push({ op: 'insert', parent, id: node.id, before: null })
				for (const child of node.children) walk(child, node.id)
				// A body starts on its node once the node's subtree is in place.
				ops.push(...mounts.mountOps(node))
			}
			for (const child of container.children) walk(child, container.id)
			return ops
		},
		eventsTable: () => {
			const table: Array<[number, Record<string, boolean>]> = []
			const walk = (node: LiveNode): void => {
				if (node.wireEvents !== undefined) {
					table.push([node.id, { ...node.wireEvents.preventDefault }])
				}
				for (const child of node.children) walk(child)
			}
			for (const child of container.children) walk(child)
			return table
		},
		dropTree: () => {
			for (const child of container.children) prune(child)
			container.children = []
		},
		dispatchAt,
		mounts,
		htmlHost,
		takeEarlyCommands: () => earlyCommands?.splice(0) ?? [],
		endEarlyCommands: () => {
			const taken = earlyCommands ?? []
			earlyCommands = undefined
			return taken
		},
	}
}

/** The wire is JSON-only: a value that does not serialize stays server-side
 * and the client receives null. Html vocabulary props and command options are
 * plain data, so this only guards against a vocabulary this host does not know. */
const jsonOf = (value: unknown): Json => {
	try {
		return JSON.parse(JSON.stringify(value ?? null)) as Json
	} catch {
		return null
	}
}

/** `Html.Host` members that return a value at once: a round trip cannot. */
const refuse = (command: string): never => {
	throw new Error(
		`Html.Host.${command} returns a value at once, which a liveview client cannot answer ` +
			`over the wire. Use a LiveMount that does the work in the browser and sends the result ` +
			`(docs/liveview/client-hooks.md §6).`,
	)
}
