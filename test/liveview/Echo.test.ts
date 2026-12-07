import { describe, expect, it } from '@effect/vitest'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { type MountOp, isMountOp, Widgets } from '../../src/liveview/client/Widgets.ts'
import { LiveMount } from '../../src/liveview/mount.ts'
import { makeSession } from '../../src/liveview/server/Session.ts'

// A real session and a real client widget runtime joined by a 50 ms delay
// each way, as a slow network would. The user types faster than a round trip,
// so args the server renders from an older result arrive after newer keys.
// The widget must never take them: that is the editor jumping back.

/** The editor's state in the browser, and every time args overwrote it. */
class Editor {
	text = ''
	readonly rewinds: Array<{ readonly had: string; readonly got: string }> = []
	emit: (text: string) => void = () => {
		throw new Error('the body has not started')
	}

	type(key: string): void {
		this.text += key
		this.emit(this.text)
	}
}

const Message = UiSchema.TaggedEnum({
	ChangedText: { text: Schema.String },
	ClickedCount: {},
})

/**
 * A note whose text mount edits `editor`. The body keeps the editor in its
 * closure and draws nothing on its element, so any node stands in for it.
 */
const makeNote = (editor: Editor) => {
	const TextMount = LiveMount.makeStream(
		'Text',
		{ args: { text: Schema.String }, result: Schema.String },
		(_element: HTMLDivElement, args, changes) =>
			Stream.callback<string>((queue) =>
				Effect.gen(function* () {
					editor.text = args.text
					editor.emit = (text) => Queue.offerUnsafe(queue, text)
					yield* Stream.runForEach(changes, ({ text }) =>
						Effect.sync(() => {
							if (text !== editor.text)
								editor.rewinds.push({ had: editor.text, got: text })
							editor.text = text
						}),
					).pipe(Effect.forkScoped)
				}),
			),
	)
	const Note = Html.component({
		name: 'Note',
		model: Schema.Struct({ text: Schema.String, count: Schema.Int }),
		message: Message,
	}).make({
		init: () => ({ text: '', count: 0 }),
		update: {
			ChangedText: ($, { text }) => $.evolve({ text }),
			ClickedCount: ($) => $.evolve({ count: (n) => n + 1 }),
		},
		view: (h, model) =>
			h.div.children(
				h.div.onMount(
					TextMount({ text: model.text }).pipe(
						Mount.map((text) => Message.ChangedText({ text })),
					),
				),
				h.button.on('click', Message.ClickedCount()).children(String(model.count)),
			),
	})
	return { mounts: LiveMount.registry([TextMount]), Note }
}

const LATENCY = 50
/** Twelve ASCII keys, so a split by code unit is a split by key. */
const KEYS = 'hello world!'

/**
 * Types KEYS 20 ms apart with a click after the sixth, and returns the
 * editor and the text the server ends with. `naive` makes the client take
 * every args it receives, as it would with no seq/ack rule.
 */
const typeOverSlowLink = (naive: boolean) =>
	Effect.gen(function* () {
		const editor = new Editor()
		const { mounts, Note } = makeNote(editor)
		const session = yield* makeSession({ component: Note, props: {}, mounts })
		const toServer = (f: () => void) => setTimeout(f, LATENCY)
		const element = {}
		const widgets = new Widgets<object>(
			mounts,
			(message) => {
				toServer(() => session.result(message))
				return true
			},
			(message) => {
				throw new Error(message)
			},
		)
		const toClient = (op: MountOp): MountOp =>
			naive && op.op === 'mountArgs' ? { ...op, ack: Number.MAX_SAFE_INTEGER } : op
		session.setOnFrame((frame) =>
			setTimeout(() => {
				if (frame.type !== 'ops') return
				for (const op of frame.ops) {
					if (isMountOp(op)) widgets.apply(toClient(op), () => element)
				}
			}, LATENCY),
		)
		yield* Effect.sleep('150 millis')

		for (const [index, key] of KEYS.split('').entries()) {
			editor.type(key)
			if (index === 5) {
				const button = session.host.roots[0]!.children[1]!.id
				toServer(() =>
					session.dispatch({ target: button, event: 'click', payload: click }),
				)
			}
			yield* Effect.sleep('20 millis')
		}
		yield* Effect.sleep('400 millis')
		widgets.stopAll()
		const [[, , , serverArgs] = []] = session.host.mounts.entries()
		const clicks = session.host.roots[0]!.children[1]!.children[0]!.text
		return { editor, server: (serverArgs as { text: string } | undefined)?.text, clicks }
	}).pipe(Effect.scoped)

const click = {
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

describe('typing into a mount over a slow link', () => {
	it.live('never rewinds the editor, and both sides end with every key', () =>
		Effect.gen(function* () {
			const { editor, server, clicks } = yield* typeOverSlowLink(false)
			expect(clicks).toBe('1')
			expect(editor.rewinds).toEqual([])
			expect(editor.text).toBe(KEYS)
			expect(server).toBe(KEYS)
		}),
	)

	it.live('rewinds when the client takes every args it receives', () =>
		Effect.gen(function* () {
			// Proves the test above can fail: the same run without the rule.
			const { editor } = yield* typeOverSlowLink(true)
			expect(editor.rewinds.length).toBeGreaterThan(0)
		}),
	)
})
