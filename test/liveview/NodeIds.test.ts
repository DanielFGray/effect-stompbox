import { describe, expect, it } from '@effect/vitest'

import { NodeIds, type TreeNode } from '../../src/liveview/client/NodeIds.ts'

interface Fake extends TreeNode<Fake> {
	readonly childNodes: Array<Fake>
}

const node = (...childNodes: Array<Fake>): Fake => ({ childNodes })

describe('NodeIds', () => {
	it('forgets every descendant of a removed node, text nodes included', () => {
		const text = node()
		const inner = node(text)
		const outer = node(inner)
		const sibling = node()
		const ids = new NodeIds<Fake>()
		ids.bind(1, outer)
		ids.bind(2, inner)
		ids.bind(3, text)
		ids.bind(4, sibling)

		expect(new Set(ids.forget(outer))).toEqual(new Set([1, 2, 3]))
		expect(ids.node(2)).toBeUndefined()
		expect(ids.node(3)).toBeUndefined()
		expect(ids.node(4)).toBe(sibling)
	})

	it('walks past a node the server never named', () => {
		// The page may hold nodes the server never named, such as a widget's
		// own DOM; the ids below one are still forgotten.
		const text = node()
		const unnamed = node(text)
		const outer = node(unnamed)
		const ids = new NodeIds<Fake>()
		ids.bind(1, outer)
		ids.bind(2, text)

		expect(new Set(ids.forget(outer))).toEqual(new Set([1, 2]))
	})

	it('forgets nothing after clear, and binds afresh', () => {
		const a = node()
		const ids = new NodeIds<Fake>()
		ids.bind(1, a)
		ids.clear()
		expect(ids.forget(a)).toEqual([])
		ids.bind(1, a)
		expect(ids.node(1)).toBe(a)
	})
})
