import { describe, expect, it } from '@effect/vitest'
import { Effect, Queue, Schema, Stream } from 'effect'

import { Widgets, type MountResultMessage } from '../../src/liveview/client/Widgets.ts'
import { LiveMount } from '../../src/liveview/mount.ts'

/** A stand-in for a widget's DOM element: what the body did to it. */
class Probe {
	running = false
	closed = 0
	readonly args: Array<string> = []
	/** Set by the body: sends a result, as a user's edit would. */
	emit: (text: string) => void = () => {
		throw new Error('the body has not started')
	}
}

const Probed = LiveMount.makeStream(
	'Probed',
	{ args: { text: Schema.String }, result: Schema.String },
	(probe: Probe, _args, changes) =>
		Stream.callback<string>((queue) =>
			Effect.gen(function* () {
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						probe.running = true
					}),
					() =>
						Effect.sync(() => {
							probe.running = false
							probe.closed++
						}),
				)
				probe.emit = (text) => Queue.offerUnsafe(queue, text)
				yield* Stream.runForEach(changes, ({ text }) =>
					Effect.sync(() => probe.args.push(text)),
				).pipe(Effect.forkScoped)
			}),
		),
)

const setup = () => {
	const posted: Array<MountResultMessage> = []
	const warnings: Array<string> = []
	const probes = new Map<number, Probe>()
	const widgets = new Widgets<Probe>(
		LiveMount.registry([Probed]),
		(message) => posted.push(message),
		(message) => warnings.push(message),
	)
	const nodeOf = (id: number): Probe => {
		const probe = probes.get(id) ?? new Probe()
		probes.set(id, probe)
		return probe
	}
	const mount = (mid: number, id: number, seq = 0) =>
		widgets.apply(
			{ op: 'mount', mid, id, name: 'Probed', args: { text: 'a' }, seq },
			nodeOf,
		)
	return { widgets, posted, warnings, probe: nodeOf, mount, nodeOf }
}

/** Lets the body's fibers run. */
const turn = Effect.sleep('5 millis')

describe('client widgets', () => {
	it.live('closes the body on unmount, removal and stopAll', () =>
		Effect.gen(function* () {
			const { widgets, probe, mount } = setup()
			mount(1, 10)
			mount(2, 20)
			mount(3, 30)
			yield* turn
			expect([10, 20, 30].map((id) => probe(id).running)).toEqual([true, true, true])

			widgets.apply({ op: 'unmount', mid: 1 }, probe)
			widgets.stopOn([20])
			yield* turn
			expect([10, 20, 30].map((id) => probe(id).closed)).toEqual([1, 1, 0])

			widgets.stopAll()
			yield* turn
			expect(probe(30).closed).toBe(1)
		}),
	)

	it.live('numbers results from the mount op’s seq', () =>
		Effect.gen(function* () {
			const { posted, probe, mount } = setup()
			mount(1, 10, 7)
			yield* turn
			probe(10).emit('b')
			yield* turn
			expect(posted).toEqual([{ type: 'mountResult', mid: 1, seq: 8, result: 'b' }])
		}),
	)

	it.live('holds args rendered before the server applied every result', () =>
		Effect.gen(function* () {
			const { widgets, probe, mount } = setup()
			mount(1, 10)
			yield* turn
			probe(10).emit('ab')
			probe(10).emit('abc')
			yield* turn

			widgets.apply({ op: 'mountArgs', mid: 1, ack: 1, args: { text: 'ab' } }, probe)
			yield* turn
			expect(probe(10).args).toEqual([])

			widgets.apply({ op: 'mountArgs', mid: 1, ack: 2, args: { text: 'abc' } }, probe)
			yield* turn
			expect(probe(10).args).toEqual(['abc'])
		}),
	)

	it.live('delivers held args once an ack says they are current', () =>
		Effect.gen(function* () {
			const { widgets, probe, mount } = setup()
			mount(1, 10)
			yield* turn
			probe(10).emit('ab')
			yield* turn
			// A server-side change rendered before the result arrived.
			widgets.apply(
				{ op: 'mountArgs', mid: 1, ack: 0, args: { text: 'reverted' } },
				probe,
			)
			widgets.apply({ op: 'mountAck', mid: 1, ack: 1 }, probe)
			yield* turn
			expect(probe(10).args).toEqual(['reverted'])
		}),
	)

	it.live('stops waiting for results in flight when the socket closes', () =>
		Effect.gen(function* () {
			const { widgets, posted, probe, mount } = setup()
			mount(1, 10)
			yield* turn
			probe(10).emit('ab')
			yield* turn
			widgets.apply(
				{ op: 'mountArgs', mid: 1, ack: 0, args: { text: 'reverted' } },
				probe,
			)
			widgets.disconnected()
			yield* turn
			expect(probe(10).args).toEqual(['reverted'])

			// Numbering continues past the result that may have been lost.
			probe(10).emit('x')
			yield* turn
			expect(posted.map((message) => message.seq)).toEqual([1, 2])
		}),
	)

	it('warns on a mount this client does not have, and starts nothing', () => {
		const { widgets, warnings, nodeOf } = setup()
		widgets.apply(
			{ op: 'mount', mid: 1, id: 10, name: 'Missing', args: {}, seq: 0 },
			nodeOf,
		)
		expect(warnings).toEqual(["mount Missing is not in this client's LiveMount registry"])
	})
})
