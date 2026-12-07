import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Schema, Stream } from 'effect'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html, HtmlCommand } from 'effect/ui/html'

import { LiveMount } from '../../src/liveview/mount.ts'
import { type LiveNode, makeLiveHost } from '../../src/liveview/server/Host.ts'
import { makeSession, type UnsequencedFrame } from '../../src/liveview/server/Session.ts'
import type { Op } from '../../src/liveview/Wire.ts'

// A session with no transport: frames are collected as the host emits them,
// and results enter through `session.result` as the gateway would pass them.

const Editor = LiveMount.makeStream(
	'Editor',
	{ args: { text: Schema.String }, result: Schema.String },
	() => Stream.never,
)
const Chart = LiveMount.makeStream(
	'Chart',
	{ args: { points: Schema.Finite }, result: Schema.String },
	() => Stream.never,
)
const mounts = LiveMount.registry([Editor, Chart])

const Message = UiSchema.TaggedEnum({
	ChangedText: { text: Schema.String },
	ClickedRevert: {},
	ClickedHide: {},
	ClickedSwap: {},
	ClickedFocus: {},
})

const Field = Html.ref('Note.field', 'input')

const Note = Html.component({
	name: 'Note',
	model: Schema.Struct({
		text: Schema.String,
		shown: Schema.Boolean,
		chart: Schema.Boolean,
	}),
	message: Message,
}).make({
	init: () => ({ text: 'milk', shown: true, chart: false }),
	update: {
		ChangedText: ($, { text }) => $.evolve({ text }),
		ClickedRevert: ($) => $.evolve({ text: 'milk' }),
		ClickedHide: ($) => $.evolve({ shown: false }),
		ClickedSwap: ($) => $.evolve({ chart: true }),
		ClickedFocus: ($) => $.run(HtmlCommand.focus(Field, () => Component.noop)),
	},
	view: (h, model) =>
		h.div.children(
			model.shown
				? h.div.onMount(
						model.chart
							? Chart({ points: 3 }).pipe(Mount.map(() => Component.noop))
							: Editor({ text: model.text }).pipe(
									// "ignore" renders nothing: the case an ack must cover alone.
									Mount.map((text) =>
										text === 'ignore' ? Component.noop : Message.ChangedText({ text }),
									),
								),
					)
				: h.p.children('hidden'),
			h.input.ref(Field),
			h.button.on('click', Message.ClickedRevert()).children('revert'),
			h.button.on('click', Message.ClickedHide()).children('hide'),
			h.button.on('click', Message.ClickedSwap()).children('swap'),
			h.button.on('click', Message.ClickedFocus()).children('focus'),
		),
})

const start = Effect.gen(function* () {
	const session = yield* makeSession({ component: Note, props: {}, mounts })
	const frames: Array<UnsequencedFrame> = []
	session.setOnFrame((frame) => frames.push(frame))
	yield* settle
	/** The ops emitted since the last call. */
	const ops = (): ReadonlyArray<Op> =>
		frames.splice(0).flatMap((frame) => (frame.type === 'ops' ? frame.ops : []))
	const click = (label: string) =>
		Effect.gen(function* () {
			session.dispatch({
				target: buttonId(session.host.roots, label),
				event: 'click',
				payload: clickPayload,
			})
			yield* settle
		})
	const result = (mid: number, seq: number, value: unknown) =>
		Effect.gen(function* () {
			session.result({ mid, seq, result: value })
			yield* settle
		})
	return { session, ops, click, result }
})

/** The payload the browser applier sends for a click. */
const clickPayload = {
	button: 0,
	x: 0,
	y: 0,
	shift: false,
	ctrl: false,
	alt: false,
	meta: false,
	pointerId: -1,
	pointerType: '',
}

/** Renders, stand-ins and the microtask flush all finish within a few ms. */
const settle = Effect.sleep('20 millis')

const of = <K extends Op['op']>(ops: ReadonlyArray<Op>, kind: K) =>
	ops.filter((op): op is Extract<Op, { op: K }> => op.op === kind)

describe('liveview mounts, server side', () => {
	it.live(
		'starts the body with its args, and answers a result with new args and its ack',
		() =>
			Effect.gen(function* () {
				const { ops, result } = yield* start
				const [mount] = of(ops(), 'mount')
				assert(mount !== undefined, 'a mount op')
				expect(mount).toMatchObject({ name: 'Editor', args: { text: 'milk' }, seq: 0 })

				yield* result(mount.mid, 1, 'milk, eggs')
				expect(of(ops(), 'mountArgs')).toEqual([
					{ op: 'mountArgs', mid: mount.mid, ack: 1, args: { text: 'milk, eggs' } },
				])
			}).pipe(Effect.scoped),
	)

	it.live('acks a result that renders nothing', () =>
		Effect.gen(function* () {
			const { ops, result } = yield* start
			const [mount] = of(ops(), 'mount')
			yield* result(mount!.mid, 1, 'ignore')
			const after = ops()
			expect(of(after, 'mountArgs')).toEqual([])
			expect(of(after, 'mountAck')).toEqual([{ op: 'mountAck', mid: mount!.mid, ack: 1 }])
		}).pipe(Effect.scoped),
	)

	it.live('drops and acks a result that does not decode, and keeps the session', () =>
		Effect.gen(function* () {
			const { ops, result } = yield* start
			const [mount] = of(ops(), 'mount')
			yield* result(mount!.mid, 1, { not: 'a string' })
			expect(of(ops(), 'mountAck')).toEqual([{ op: 'mountAck', mid: mount!.mid, ack: 1 }])

			yield* result(mount!.mid, 2, 'bread')
			expect(of(ops(), 'mountArgs')).toMatchObject([{ ack: 2, args: { text: 'bread' } }])
		}).pipe(Effect.scoped),
	)

	it.live('ignores a result it already received', () =>
		Effect.gen(function* () {
			const { ops, result } = yield* start
			const [mount] = of(ops(), 'mount')
			yield* result(mount!.mid, 1, 'bread')
			ops()
			yield* result(mount!.mid, 1, 'jam')
			expect(of(ops(), 'mountArgs')).toEqual([])
		}).pipe(Effect.scoped),
	)

	it.live('sends args a render changed on its own with the current ack', () =>
		Effect.gen(function* () {
			const { ops, click, result } = yield* start
			const [mount] = of(ops(), 'mount')
			yield* result(mount!.mid, 1, 'bread')
			ops()
			yield* click('revert')
			expect(of(ops(), 'mountArgs')).toMatchObject([{ ack: 1, args: { text: 'milk' } }])
		}).pipe(Effect.scoped),
	)

	it.live('ends the instance when its element goes', () =>
		Effect.gen(function* () {
			const { session, ops, click } = yield* start
			const [mount] = of(ops(), 'mount')
			yield* click('hide')
			expect(of(ops(), 'unmount')).toEqual([{ op: 'unmount', mid: mount!.mid }])
			expect(session.host.mounts.entries()).toEqual([])
		}).pipe(Effect.scoped),
	)

	it.live('swapping the mount on one element ends only the old instance', () =>
		Effect.gen(function* () {
			const { session, ops, click } = yield* start
			const [editor] = of(ops(), 'mount')
			yield* click('swap')
			const after = ops()
			const [chart] = of(after, 'mount')
			expect(chart).toMatchObject({ name: 'Chart', id: editor!.id, args: { points: 3 } })
			expect(chart!.mid).not.toBe(editor!.mid)
			expect(of(after, 'unmount')).toEqual([{ op: 'unmount', mid: editor!.mid }])
			expect(session.host.mounts.entries().map(([mid]) => mid)).toEqual([chart!.mid])
		}).pipe(Effect.scoped),
	)

	it.live('lists live instances for the page and replays them in the snapshot', () =>
		Effect.gen(function* () {
			const { session, ops, result } = yield* start
			const [mount] = of(ops(), 'mount')
			yield* result(mount!.mid, 1, 'bread')
			expect(session.host.mounts.entries()).toEqual([
				[mount!.mid, mount!.id, 'Editor', { text: 'bread' }, 1],
			])
			expect(of(session.host.snapshot(), 'mount')).toEqual([
				{ ...mount!, args: { text: 'bread' }, seq: 1 },
			])
		}).pipe(Effect.scoped),
	)

	it.live('a focus before any connection is kept once for the first one', () =>
		Effect.gen(function* () {
			const { session, ops, click } = yield* start
			ops()
			yield* click('focus')
			const [focus] = of(ops(), 'command')
			expect(focus).toMatchObject({ name: 'focus' })
			expect(session.host.takeEarlyCommands()).toEqual([focus])
			expect(session.host.takeEarlyCommands()).toEqual([])

			yield* click('focus')
			expect(of(ops(), 'command')).toHaveLength(1)
			expect(session.host.takeEarlyCommands()).toEqual([])
		}).pipe(Effect.scoped),
	)
})

describe('liveview element commands', () => {
	it('refuses the commands that return a value, naming them', () => {
		const { htmlHost } = makeLiveHost(() => {})
		const element = {} as globalThis.Element
		expect(() => htmlHost.measure(element)).toThrow(/Html\.Host\.measure/)
		expect(() => htmlHost.requestSubmit(element)).toThrow(/Html\.Host\.requestSubmit/)
		expect(() => htmlHost.showPicker(element)).toThrow(/Html\.Host\.showPicker/)
	})
})

/** The id of the button whose text is `label`. */
const buttonId = (roots: ReadonlyArray<LiveNode>, label: string): number => {
	const find = (nodes: ReadonlyArray<LiveNode>): LiveNode | undefined => {
		for (const node of nodes) {
			if (node.tag === 'button' && node.children[0]?.text === label) return node
			const found = find(node.children)
			if (found !== undefined) return found
		}
		return undefined
	}
	const button = find(roots)
	if (button === undefined) throw new Error(`no button ${label}`)
	return button.id
}
