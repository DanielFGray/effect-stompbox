import { describe, expect, it } from '@effect/vitest'

import { LiveClient } from '../../src/liveview/client/Applier.ts'

describe('LiveClient listener management', () => {
	it('removes DOM event listeners dropped by a subsequent events op', () => {
		const added = new Map<string, EventListener>()
		const removed = new Array<string>()
		const node = {
			addEventListener: (name: string, fn: EventListener) => {
				added.set(name, fn)
			},
			removeEventListener: (name: string, fn: EventListener) => {
				if (added.get(name) === fn) {
					added.delete(name)
					removed.push(name)
				}
			},
		} as unknown as HTMLElement

		const client = new LiveClient('ws://localhost/live', new Map())
		const listen = (
			client as unknown as {
				listen: (
					id: number,
					node: HTMLElement,
					prevent: Readonly<Record<string, boolean>>,
				) => void
			}
		).listen.bind(client)

		listen(2, node, { click: false, input: false })
		expect([...added.keys()]).toEqual(['click', 'input'])
		expect(removed).toEqual([])

		const clickHandler = added.get('click')
		// Keep click, drop input, add keydown.
		listen(2, node, { click: true, keydown: false })
		expect([...added.keys()].sort()).toEqual(['click', 'keydown'])
		expect(removed).toEqual(['input'])
		// Unchanged listener keeps its registration without re-adding.
		expect(added.get('click')).toBe(clickHandler)

		// Drop all listeners.
		listen(2, node, {})
		expect([...added.keys()]).toEqual([])
		expect(removed).toEqual(['input', 'click', 'keydown'])
	})
})
