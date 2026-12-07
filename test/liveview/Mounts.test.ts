import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Schema, Stream } from 'effect'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html, HtmlCommand } from 'effect/ui/html'

import { LiveMount } from '../../src/liveview/mount.ts'
import { type LiveNode, makeLiveHost } from '../../src/liveview/server/Host.ts'
import { makeSession } from '../../src/liveview/server/Session.ts'
import type { Op } from '../../src/liveview/Wire.ts'

// A session with no transport: ops are collected as the host emits them,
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

/** Mounts the note and waits for its editor's `mount` op. */
const start = Effect.gen(function* () {
	const session = yield* makeSession({ component: Note, props: {}, mounts })
	const emitted: Array<Op> = []
	session.setOnFrame((frame) => {
		if (frame.type === 'ops') emitted.push(...frame.ops)
	})
	/**
	 * The ops emitted since the last call, once one of each kind has arrived.
	 * With no kinds it waits a fixed time, to assert that nothing came.
	 */
	const ops = (...kinds: ReadonlyArray<Op['op']>) =>
		Effect.gen(function* () {
			if (kinds.length === 0) yield* Effect.sleep('50 millis')
			yield* Effect.sleep('2 millis').pipe(
				Effect.repeat({
					until: () => kinds.every((kind) => emitted.some((op) => op.op === kind)),
				}),
				Effect.timeout('2 seconds'),
			)
			return emitted.splice(0)
		})
	const click = (label: string) =>
		Effect.sync(() =>
			session.dispatch({
				target: buttonId(session.host.roots, label),
				event: 'click',
				payload: clickPayload,
			}),
		)
	const [mount] = of(yield* ops('mount'), 'mount')
	assert(mount !== undefined, 'a mount op')
	const { mid } = mount
	const result = (seq: number, value: unknown) =>
		Effect.sync(() => session.result({ mid, seq, result: value }))
	return { session, mount, ops, click, result }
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

const of = <K extends Op['op']>(ops: ReadonlyArray<Op>, kind: K) =>
	ops.filter((op): op is Extract<Op, { op: K }> => op.op === kind)

describe('liveview mounts, server side', () => {
	it.live(
		'starts the body with its args, and answers a result with new args and its ack',
		() =>
			Effect.gen(function* () {
				const { mount, ops, result } = yield* start
				expect(mount).toMatchObject({ name: 'Editor', args: { text: 'milk' }, seq: 0 })

				yield* result(1, 'milk, eggs')
				expect(of(yield* ops('mountArgs'), 'mountArgs')).toEqual([
					{ op: 'mountArgs', mid: mount.mid, ack: 1, args: { text: 'milk, eggs' } },
				])
			}).pipe(Effect.scoped),
	)

	it.live('acks a result that renders nothing', () =>
		Effect.gen(function* () {
			const { mount, ops, result } = yield* start
			yield* result(1, 'ignore')
			const after = yield* ops('mountAck')
			expect(of(after, 'mountArgs')).toEqual([])
			expect(of(after, 'mountAck')).toEqual([{ op: 'mountAck', mid: mount.mid, ack: 1 }])
		}).pipe(Effect.scoped),
	)

	it.live('drops and acks a result that does not decode, and keeps the session', () =>
		Effect.gen(function* () {
			const { mount, ops, result } = yield* start
			yield* result(1, { not: 'a string' })
			expect(of(yield* ops('mountAck'), 'mountAck')).toEqual([
				{ op: 'mountAck', mid: mount.mid, ack: 1 },
			])

			yield* result(2, 'bread')
			expect(of(yield* ops('mountArgs'), 'mountArgs')).toMatchObject([
				{ ack: 2, args: { text: 'bread' } },
			])
		}).pipe(Effect.scoped),
	)

	it.live('ignores a result it already received', () =>
		Effect.gen(function* () {
			const { ops, result } = yield* start
			yield* result(1, 'bread')
			yield* ops('mountArgs')
			yield* result(1, 'jam')
			expect(of(yield* ops(), 'mountArgs')).toEqual([])
		}).pipe(Effect.scoped),
	)

	it.live('sends args a render changed on its own with the current ack', () =>
		Effect.gen(function* () {
			const { ops, click, result } = yield* start
			yield* result(1, 'bread')
			yield* ops('mountArgs')
			yield* click('revert')
			expect(of(yield* ops('mountArgs'), 'mountArgs')).toMatchObject([
				{ ack: 1, args: { text: 'milk' } },
			])
		}).pipe(Effect.scoped),
	)

	it.live('ends the instance when its element goes', () =>
		Effect.gen(function* () {
			const { session, mount, ops, click } = yield* start
			yield* click('hide')
			expect(of(yield* ops('unmount'), 'unmount')).toEqual([
				{ op: 'unmount', mid: mount.mid },
			])
			expect(session.host.mounts.entries()).toEqual([])
		}).pipe(Effect.scoped),
	)

	it.live('swapping the mount on one element ends only the old instance', () =>
		Effect.gen(function* () {
			const { session, mount: editor, ops, click } = yield* start
			yield* click('swap')
			const after = yield* ops('mount', 'unmount')
			const [chart] = of(after, 'mount')
			assert(chart !== undefined, 'a mount op')
			expect(chart).toMatchObject({ name: 'Chart', id: editor.id, args: { points: 3 } })
			expect(chart.mid).not.toBe(editor.mid)
			expect(of(after, 'unmount')).toEqual([{ op: 'unmount', mid: editor.mid }])
			expect(session.host.mounts.entries().map(([mid]) => mid)).toEqual([chart.mid])
		}).pipe(Effect.scoped),
	)

	it.live('lists live instances for the page and replays them in the snapshot', () =>
		Effect.gen(function* () {
			const { session, mount, ops, result } = yield* start
			yield* result(1, 'bread')
			yield* ops('mountArgs')
			expect(session.host.mounts.entries()).toEqual([
				[mount.mid, mount.id, 'Editor', { text: 'bread' }, 1],
			])
			expect(of(session.host.snapshot(), 'mount')).toEqual([
				{ ...mount, args: { text: 'bread' }, seq: 1 },
			])
		}).pipe(Effect.scoped),
	)

	it.live('keeps a focus for the page or the first connection, until it connects', () =>
		Effect.gen(function* () {
			const { session, ops, click } = yield* start
			yield* click('focus')
			const [first] = of(yield* ops('command'), 'command')
			expect(first).toMatchObject({ name: 'focus' })
			// The page takes the first; one after its render waits for the Join.
			expect(session.host.takeEarlyCommands()).toEqual([first])
			yield* click('focus')
			const [second] = of(yield* ops('command'), 'command')
			expect(session.host.endEarlyCommands()).toEqual([second])

			// Connected: frames carry the next one, and nothing keeps it.
			yield* click('focus')
			expect(of(yield* ops('command'), 'command')).toHaveLength(1)
			expect(session.host.endEarlyCommands()).toEqual([])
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
