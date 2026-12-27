import { describe, expect, it } from '@effect/vitest'

import type { LiveNode } from '../../src/liveview/server/Host.ts'
import { serializeChildren, serializeNode } from '../../src/liveview/server/Serialize.ts'

const node = (partial: Partial<LiveNode> & { id: number }): LiveNode => ({
	tag: undefined,
	text: undefined,
	attrs: {},
	props: {},
	children: [],
	parent: undefined,
	events: undefined,
	...partial,
})

describe('serialize', () => {
	it('an element carries its id and attributes', () => {
		const el = node({
			id: 4,
			tag: 'div',
			attrs: { class: 'app', id: 'x' },
		})
		expect(serializeNode(el)).toBe('<div data-lv="4" class="app" id="x"></div>')
	})

	it('a text node is preceded by its id comment and escaped', () => {
		const text = node({ id: 7, text: 'a < b & "c"' })
		expect(serializeNode(text)).toBe('<!--lv:7-->a &lt; b &amp; "c"')
	})

	it('attributes are escaped', () => {
		const el = node({
			id: 2,
			tag: 'a',
			attrs: { title: 'x "y" <z> &' },
		})
		expect(serializeNode(el)).toBe(
			'<a data-lv="2" title="x &quot;y&quot; &lt;z&gt; &amp;"></a>',
		)
	})

	it('a view-set data-lv cannot shadow the node id', () => {
		const el = node({ id: 5, tag: 'span', attrs: { 'data-lv': '999' } })
		expect(serializeNode(el)).toBe('<span data-lv="5"></span>')
	})

	it('void elements have no end tag', () => {
		const input = node({ id: 13, tag: 'input', attrs: { name: 'draft' } })
		expect(serializeNode(input)).toBe('<input data-lv="13" name="draft">')
	})

	it('reflected props paint controlled state', () => {
		const input = node({
			id: 8,
			tag: 'input',
			props: { value: 'hello', checked: true, ignored: { deep: 1 } },
		})
		expect(serializeNode(input)).toBe('<input data-lv="8" value="hello" checked="">')
	})

	it('a false boolean prop is omitted', () => {
		const option = node({
			id: 9,
			tag: 'option',
			props: { selected: false, value: 'a' },
		})
		expect(serializeNode(option)).toBe('<option data-lv="9" value="a"></option>')
	})

	it('children keep order and nesting', () => {
		const child = node({ id: 3, tag: 'p', children: [node({ id: 4, text: 'hi' })] })
		const root = node({ id: 2, tag: 'div', children: [child] })
		expect(serializeNode(root)).toBe(
			'<div data-lv="2"><p data-lv="3"><!--lv:4-->hi</p></div>',
		)
	})

	it('an undefined attribute is skipped', () => {
		const el = node({ id: 2, tag: 'div', attrs: { title: undefined } })
		expect(serializeNode(el)).toBe('<div data-lv="2"></div>')
	})

	it('serializeChildren joins without a wrapper', () => {
		const root = node({
			id: 1,
			tag: '#container',
			children: [node({ id: 2, tag: 'p' }), node({ id: 3, text: 'x' })],
		})
		expect(serializeChildren(root.children)).toBe('<p data-lv="2"></p><!--lv:3-->x')
	})

	it('serializes textarea value prop as escaped text content instead of an attribute', () => {
		const textarea = node({
			id: 10,
			tag: 'textarea',
			props: { value: 'a < b & "c"', disabled: true },
		})
		expect(serializeNode(textarea)).toBe(
			'<textarea data-lv="10" disabled="">a &lt; b &amp; "c"</textarea>',
		)
	})
})
