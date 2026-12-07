/**
 * The server side of liveview mounts (docs/liveview/client-hooks.md §4, §5):
 * the stand-in Effect UI runs in place of each mount body, the args and acks
 * each commit sends, and the routing of results arriving from the browser.
 *
 * The body never runs here. The stand-in tells the client to start it, feeds
 * results the client sends back into the component, and tells the client
 * when the mount ends.
 */
import { Effect, Queue, Result } from 'effect'
import type { Mount, Renderer } from 'effect/ui'

import type { Definition, Registry } from '../LiveMount.ts'
import type { Json, MountEntry, Op } from '../Wire.ts'
import type { LiveNode } from './Host.ts'

export interface MountTable {
	/** `Renderer.Host.runsMounts`: the stand-in for one mount instance. */
	readonly runsMounts: (
		mount: Renderer.HostMount<LiveNode>,
		send: (result: unknown) => Effect.Effect<void>,
	) => Effect.Effect<void>
	/** Called at the end of each render: records `mountArgs` for changed args
	 * and `mountAck` for results applied since the last ack. */
	readonly commit: () => void
	/** Routes a result from the browser to its instance. */
	readonly result: (mid: number, seq: number, raw: unknown) => ResultRouting
	/** The `mount` ops for the instances on `node`, for the reconnect snapshot. */
	readonly mountOps: (node: LiveNode) => ReadonlyArray<Op>
	/** Every live instance, for the SSR page's `__lv.mounts`. */
	readonly entries: () => ReadonlyArray<MountEntry>
}

/** What became of a result from the browser. */
export type ResultRouting =
	| 'queued'
	/** No live instance has this id: it ended before the result arrived. */
	| 'no-instance'
	/** The instance already received a result with this `seq` or a later one. */
	| 'stale'

export const makeMountTable = (options: {
	readonly registry: Registry
	readonly record: (op: Op) => void
	/** Sends what was recorded outside a render in a frame of its own. */
	readonly flushSoon: () => void
}): MountTable => {
	const { registry, record, flushSoon } = options
	let nextMid = 0
	const instances = new Map<number, Instance>()

	const runsMounts: MountTable['runsMounts'] = (mount, send) => {
		let mid: number | undefined
		return Effect.gen(function* () {
			const definition = registry.get(mount.mount.name)
			if (definition === undefined) {
				return yield* Effect.die(
					new Error(
						`The mount ${mount.mount.name} is not in this liveview session's LiveMount registry`,
					),
				)
			}
			const inbox = yield* Queue.unbounded<Arrival>()
			const instance: Instance = {
				mid: ++nextMid,
				host: mount,
				definition,
				inbox,
				sent: mount.mount,
				received: 0,
				applied: 0,
				acked: 0,
			}
			mid = instance.mid
			instances.set(instance.mid, instance)
			record(mountOp(instance))
			flushSoon()

			const receive = Effect.gen(function* () {
				const { seq, raw } = yield* Queue.take(inbox)
				const decoded = definition.result.decode(raw)
				if (Result.isSuccess(decoded)) yield* send(decoded.success)
				else
					yield* Effect.logWarning(
						`rejected a ${definition.name} result`,
						decoded.failure,
					)
				instance.applied = seq
				// `send` applied the message; its render and commit run in a flush
				// the kernel scheduled on this scheduler. Yielding once puts this
				// check behind that flush, so an ack sent here is one no commit
				// carried: the result rendered nothing.
				yield* Effect.yieldNow
				if (instance.acked < instance.applied) {
					instance.acked = instance.applied
					record({ op: 'mountAck', mid: instance.mid, ack: instance.acked })
					flushSoon()
				}
			})
			yield* definition.stream ? Effect.forever(receive) : receive
		}).pipe(
			Effect.onExit(() =>
				Effect.sync(() => {
					if (mid === undefined) return
					instances.delete(mid)
					record({ op: 'unmount', mid })
					flushSoon()
				}),
			),
		)
	}

	const mountOp = (instance: Instance): Op => ({
		op: 'mount',
		mid: instance.mid,
		id: instance.host.node.id,
		name: instance.definition.name,
		args: encodeArgs(instance, instance.sent),
		seq: instance.received,
	})

	return {
		runsMounts,
		commit: () => {
			for (const instance of instances.values()) {
				const current = instance.host.mount
				if (!instance.definition.args.equals(current.args, instance.sent.args)) {
					instance.sent = current
					instance.acked = instance.applied
					record({
						op: 'mountArgs',
						mid: instance.mid,
						ack: instance.acked,
						args: encodeArgs(instance, current),
					})
				} else if (instance.acked < instance.applied) {
					instance.acked = instance.applied
					record({ op: 'mountAck', mid: instance.mid, ack: instance.acked })
				}
			}
		},
		result: (mid, seq, raw) => {
			const instance = instances.get(mid)
			if (instance === undefined) return 'no-instance'
			if (seq <= instance.received) return 'stale'
			instance.received = seq
			Queue.offerUnsafe(instance.inbox, { seq, raw })
			return 'queued'
		},
		mountOps: (node) =>
			[...instances.values()]
				.filter((instance) => instance.host.node === node)
				.map(mountOp),
		entries: () =>
			[...instances.values()].map((instance) => [
				instance.mid,
				instance.host.node.id,
				instance.definition.name,
				encodeArgs(instance, instance.sent),
				instance.received,
			]),
	}
}

interface Instance {
	readonly mid: number
	/** Effect UI's view of the mount; `mount` is the latest render's. */
	readonly host: Renderer.HostMount<LiveNode>
	readonly definition: Definition
	readonly inbox: Queue.Queue<Arrival>
	/** The mount whose args the client last received. */
	sent: Mount.Any
	/** The highest `seq` the browser sent. */
	received: number
	/** The `seq` of the last result whose `send` returned. */
	applied: number
	/** The applied count the client last received. */
	acked: number
}

interface Arrival {
	readonly seq: number
	readonly raw: unknown
}

/** Args are values the server's own view rendered, so failing to encode them
 * is a bug in the app's args Schema, not bad input: it is a defect. */
const encodeArgs = (instance: Instance, mount: Mount.Any): Json => {
	const encoded = instance.definition.args.encode(mount.args)
	if (Result.isFailure(encoded)) {
		throw new Error(`The ${instance.definition.name} mount's args do not encode`, {
			cause: encoded.failure,
		})
	}
	return encoded.success as Json
}
