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
})
