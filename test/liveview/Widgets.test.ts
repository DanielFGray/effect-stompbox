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
	/** Whether the socket takes the next result; false is a full outbox. */
	const link = { accepts: true }
	const widgets = new Widgets<Probe>(
		LiveMount.registry([Probed]),
		(message) => {
			if (link.accepts) posted.push(message)
			return link.accepts
		},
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
	return { widgets, posted, warnings, link, probe: nodeOf, mount, nodeOf }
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

	it.live('posts after the highest seq the server acked', () =>
		Effect.gen(function* () {
			const { widgets, posted, probe, mount } = setup()
			mount(1, 10, 4)
			yield* turn
			widgets.apply({ op: 'mountAck', mid: 1, ack: 7 }, probe)
			probe(10).emit('b')
			yield* turn
			expect(posted.map((message) => message.seq)).toEqual([8])
		}),
	)

	it.live('a widget restarted by a reset continues after what it posted before', () =>
		Effect.gen(function* () {
			const { widgets, posted, probe, mount } = setup()
			mount(1, 10)
			yield* turn
			probe(10).emit('a')
			probe(10).emit('ab')
			probe(10).emit('abc')
			yield* turn
			// The reset's snapshot was built when the server had only result 1;
			// results 2 and 3 were queued behind the hello.
			widgets.stopAll()
			mount(1, 10, 1)
			yield* turn
			widgets.apply({ op: 'mountArgs', mid: 1, ack: 2, args: { text: 'ab' } }, probe)
			yield* turn
			expect(probe(10).args).toEqual([])
			widgets.apply({ op: 'mountArgs', mid: 1, ack: 3, args: { text: 'abc' } }, probe)
			probe(10).emit('abcd')
			yield* turn
			expect(probe(10).args).toEqual(['abc'])
			expect(posted.map((message) => message.seq)).toEqual([1, 2, 3, 4])
		}),
	)

	it.live('does not count a result the socket could not queue', () =>
		Effect.gen(function* () {
			const { posted, warnings, link, probe, mount } = setup()
			mount(1, 10)
			yield* turn
			link.accepts = false
			probe(10).emit('lost')
			yield* turn
			link.accepts = true
			probe(10).emit('kept')
			yield* turn
			expect(posted.map((message) => [message.seq, message.result])).toEqual([
				[1, 'kept'],
			])
			expect(warnings).toEqual(['Probed: a result was dropped while the socket was down'])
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
