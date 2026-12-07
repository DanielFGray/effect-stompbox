/**
 * The browser side of liveview mounts (docs/liveview/client-hooks.md §4, §5):
 * one widget per mount instance, each a LiveMount body run in its own fiber,
 * fed args the server renders and posting the results it produces.
 *
 * It knows nodes only through `nodeOf`, so it runs against the DOM in the
 * applier and against plain objects in tests.
 */
import { Cause, Effect, Exit, type Fiber, Queue, Result, Stream } from 'effect'

import type { Definition, Registry } from '../LiveMount.ts'
import type { Json, Op } from '../Wire.ts'

/** A result on its way to the server. */
export interface MountResultMessage {
	readonly type: 'mountResult'
	readonly mid: number
	readonly seq: number
	readonly result: unknown
}

export type MountOp = Extract<
	Op,
	{ readonly op: 'mount' | 'mountArgs' | 'mountAck' | 'unmount' }
>

export const isMountOp = (op: Op): op is MountOp =>
	op.op === 'mount' ||
	op.op === 'mountArgs' ||
	op.op === 'mountAck' ||
	op.op === 'unmount'

export class Widgets<N> {
	private readonly running = new Map<number, Widget>()

	constructor(
		private readonly registry: Registry,
		private readonly post: (message: MountResultMessage) => void,
		private readonly warn: (message: string, cause?: unknown) => void,
	) {}

	/** Applies one mount op; `nodeOf` finds the node a `mount` op names. */
	apply(op: MountOp, nodeOf: (id: number) => N | undefined): void {
		switch (op.op) {
			case 'mount': {
				const node = nodeOf(op.id)
				if (node === undefined) return this.warn(`mount ${op.name}: no node ${op.id}`)
				return this.start(op.mid, op.id, node, op.name, op.args, op.seq)
			}
			case 'mountArgs': {
				const widget = this.running.get(op.mid)
				if (widget === undefined) return
				const args = widget.definition.args.decode(op.args)
				if (Result.isFailure(args)) {
					return this.warn(`${widget.definition.name}: args do not decode`, args.failure)
				}
				widget.lastAck = Math.max(widget.lastAck, op.ack)
				// Args rendered before the server applied every result we sent would
				// rewind the widget: hold the newest until the server catches up.
				if (op.ack >= widget.awaited) {
					widget.held = undefined
					deliver(widget, args.success)
				} else {
					widget.held = { args: args.success }
				}
				return
			}
			case 'mountAck': {
				const widget = this.running.get(op.mid)
				if (widget === undefined) return
				widget.lastAck = Math.max(widget.lastAck, op.ack)
				// The server applied every result and its args are still the held
				// ones, so they are current.
				if (op.ack >= widget.awaited) release(widget)
				return
			}
			case 'unmount':
				return this.stop(op.mid)
		}
	}

	/** Stops the widgets on these nodes: they left the page. */
	stopOn(ids: ReadonlyArray<number>): void {
		const gone = new Set(ids)
		for (const widget of this.running.values()) {
			if (gone.has(widget.nodeId)) this.stop(widget.mid)
		}
	}

	stopAll(): void {
		for (const mid of this.running.keys()) this.stop(mid)
	}

	/**
	 * The socket closed. A result in flight on it may never arrive, so waiting
	 * for its ack would hold the server's changes until the user acts again:
	 * wait only for what the server confirmed, and deliver what was held.
	 * `posted` keeps counting, so no later result reuses a `seq`.
	 */
	disconnected(): void {
		for (const widget of this.running.values()) {
			widget.awaited = widget.lastAck
			release(widget)
		}
	}

	private start(
		mid: number,
		nodeId: number,
		node: N,
		name: string,
		rawArgs: Json,
		seq: number,
	): void {
		const definition = this.registry.get(name)
		if (definition === undefined) {
			return this.warn(`mount ${name} is not in this client's LiveMount registry`)
		}
		const args = definition.args.decode(rawArgs)
		if (Result.isFailure(args))
			return this.warn(`${name}: args do not decode`, args.failure)
		this.stop(mid)
		const changes = Effect.runSync(Queue.unbounded<unknown>())
		const widget: Widget = {
			mid,
			nodeId,
			definition,
			changes,
			posted: seq,
			awaited: seq,
			lastAck: seq,
			held: undefined,
			fiber: undefined,
		}
		this.running.set(mid, widget)
		const send = (result: unknown): void => {
			const encoded = definition.result.encode(result)
			if (Result.isFailure(encoded)) {
				return this.warn(`${name}: a result does not encode`, encoded.failure)
			}
			widget.posted++
			widget.awaited = widget.posted
			this.post({ type: 'mountResult', mid, seq: widget.posted, result: encoded.success })
		}
		const fiber = Effect.runFork(
			Stream.runForEach(
				definition.body(node, args.success, Stream.fromQueue(changes)),
				(result) => Effect.sync(() => send(result)),
			),
		)
		fiber.addObserver((exit) => {
			if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
				this.warn(`${name}: the mount body failed`, exit.cause)
			}
		})
		widget.fiber = fiber
	}

	private stop(mid: number): void {
		const widget = this.running.get(mid)
		if (widget === undefined) return
		this.running.delete(mid)
		// Interrupting the fiber closes the body's Scope, which releases what it
		// acquired (an editor, a chart, a listener).
		widget.fiber?.interruptUnsafe()
		Queue.shutdownUnsafe(widget.changes)
	}
}

interface Widget {
	readonly mid: number
	readonly nodeId: number
	readonly definition: Definition
	readonly changes: Queue.Queue<unknown>
	/** The `seq` of the last result posted. */
	posted: number
	/** The `seq` an ack must reach for args to be current. */
	awaited: number
	/** The highest ack received. */
	lastAck: number
	/** Args rendered before the server applied every result, newest only. */
	held: { readonly args: unknown } | undefined
	fiber: Fiber.Fiber<void> | undefined
}

const deliver = (widget: Widget, args: unknown): void => {
	Queue.offerUnsafe(widget.changes, args)
}

const release = (widget: Widget): void => {
	if (widget.held === undefined) return
	const { args } = widget.held
	widget.held = undefined
	deliver(widget, args)
}
