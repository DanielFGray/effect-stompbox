import { describe, expect, it } from '@effect/vitest'

import { makeLiveHost } from '../../src/liveview/server/Host.ts'
import type { Op } from '../../src/liveview/Wire.ts'

/** Applies `insert` and `createText` ops the way the client does, and reads
 * back the text under `parent`, children in order. */
const replayText = (ops: ReadonlyArray<Op>, parent: number): string => {
	const children = new Map<number, Array<number>>()
	const texts = new Map<number, string>()
	for (const op of ops) {
		if (op.op === 'createText') texts.set(op.id, op.text)
		if (op.op === 'insert') {
			const list = children.get(op.parent) ?? []
			const at = op.before === null ? list.length : list.indexOf(op.before)
			list.splice(at, 0, op.id)
			children.set(op.parent, list)
		}
	}
	const read = (id: number): string =>
		texts.get(id) ?? (children.get(id) ?? []).map(read).join('')
	return read(parent)
}

describe('makeLiveHost snapshot', () => {
	it('replays siblings in their order', () => {
		const live = makeLiveHost(() => {})
		const { host } = live
		const list = host.createElement('ul', {})
		host.insertBefore(live.container, list, undefined)
		for (const text of ['a', 'b', 'c']) {
			const item = host.createElement('li', {})
			host.insertBefore(list, item, undefined)
			host.insertBefore(item, host.createText(text), undefined)
		}

		expect(replayText(live.snapshot(), live.container.id)).toBe('abc')
	})

	it('detaches an already-parented node when reordering within the same parent', () => {
		const live = makeLiveHost(() => {})
		const { host } = live
		const list = host.createElement('ul', {})
		host.insertBefore(live.container, list, undefined)
		const a = host.createElement('li', {})
		const b = host.createElement('li', {})
		const c = host.createElement('li', {})
		host.insertBefore(a, host.createText('a'), undefined)
		host.insertBefore(b, host.createText('b'), undefined)
		host.insertBefore(c, host.createText('c'), undefined)
		host.insertBefore(list, a, undefined)
		host.insertBefore(list, b, undefined)
		host.insertBefore(list, c, undefined)

		// Move a before c -> [b, a, c]
		host.insertBefore(list, a, c)
		expect(list.children.map((n) => n.id)).toEqual([b.id, a.id, c.id])
		expect(replayText(live.snapshot(), live.container.id)).toBe('bac')
		expect(host.nextOf(b)).toBe(a)
		expect(host.nextOf(a)).toBe(c)

		// Move c before b -> [c, b, a]
		host.insertBefore(list, c, b)
		expect(list.children.map((n) => n.id)).toEqual([c.id, b.id, a.id])
		expect(replayText(live.snapshot(), live.container.id)).toBe('cba')

		// Inserting before self is a no-op
		host.insertBefore(list, b, b)
		expect(list.children.map((n) => n.id)).toEqual([c.id, b.id, a.id])
	})

	it('detaches a node from its previous parent when moving across parents', () => {
		const live = makeLiveHost(() => {})
		const { host } = live
		const p1 = host.createElement('div', {})
		const p2 = host.createElement('div', {})
		const child = host.createElement('span', {})
		host.insertBefore(child, host.createText('x'), undefined)
		host.insertBefore(live.container, p1, undefined)
		host.insertBefore(live.container, p2, undefined)
		host.insertBefore(p1, child, undefined)
		host.insertBefore(p2, child, undefined)

		expect(p1.children).toEqual([])
		expect(p2.children.map((n) => n.id)).toEqual([child.id])
		expect(child.parent).toBe(p2)
		expect(replayText(live.snapshot(), live.container.id)).toBe('x')
	})
})
