/**
 * Server-side HTML for a live tree: the first paint the client adopts.
 *
 * Every element carries `data-lv="<id>"`, and every text node is preceded by a
 * comment holding its id (`<!--lv:7-->text`), because a text node cannot hold
 * an attribute and wrapping it changes layout and selectors. The client maps
 * both back to node ids on load, so the first patch can address nodes the
 * browser already has instead of rebuilding them.
 *
 * Props that a browser reflects into markup (`value`, `checked`, `selected`,
 * `disabled`, `open`) are written as attributes so a controlled field paints
 * with the right state. Other props stay client-side: they are not serialisable
 * in general, and `setProp` re-applies them on the first patch anyway.
 */
import type { LiveNode } from './Host.ts'

/** Elements with no end tag; serialising children into one would be invalid. */
const voidElements: ReadonlySet<string> = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'source',
	'track',
	'wbr',
])

/** Props a browser reflects into attributes, with their attribute form. */
const reflected: ReadonlyArray<readonly [prop: string, attr: string]> = [
	['value', 'value'],
	['checked', 'checked'],
	['selected', 'selected'],
	['disabled', 'disabled'],
	['open', 'open'],
]

const escapeText = (text: string): string =>
	text.replace(/[&<>]/g, (char) =>
		char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;',
	)

const escapeAttr = (value: string): string =>
	value.replace(/[&"<>]/g, (char) =>
		char === '&' ? '&amp;' : char === '"' ? '&quot;' : char === '<' ? '&lt;' : '&gt;',
	)

const booleanAttrs: ReadonlySet<string> = new Set([
	'checked',
	'selected',
	'disabled',
	'open',
])

const propAttrs = (node: LiveNode): string => {
	const isTextarea = node.tag?.toLowerCase() === 'textarea'
	let out = ''
	for (const [prop, attr] of reflected) {
		if (isTextarea && prop === 'value') continue
		const value = node.props[prop]
		if (value === undefined) continue
		if (booleanAttrs.has(attr)) {
			if (value === true || value === '') out += ` ${attr}=""`
		} else if (typeof value === 'string' || typeof value === 'number') {
			out += ` ${attr}="${escapeAttr(String(value))}"`
		}
	}
	return out
}

const attrsOf = (node: LiveNode): string => {
	let out = ` data-lv="${node.id}"`
	for (const [name, value] of Object.entries(node.attrs)) {
		if (value === undefined) continue
		// A view that sets data-lv itself must not shadow the node id.
		if (name === 'data-lv') continue
		out += ` ${name}="${escapeAttr(value)}"`
	}
	return out + propAttrs(node)
}

/** Serialises a node and its subtree. */
export const serializeNode = (node: LiveNode): string => {
	if (node.tag === undefined) {
		return `<!--lv:${node.id}-->${escapeText(node.text ?? '')}`
	}
	const tag = node.tag.toLowerCase()
	const open = `<${node.tag}${attrsOf(node)}>`
	if (voidElements.has(tag)) return open
	if (tag === 'textarea') {
		const value = node.props['value']
		if (typeof value === 'string' || typeof value === 'number') {
			return open + escapeText(String(value)) + `</${node.tag}>`
		}
	}
	return open + serializeChildren(node.children) + `</${node.tag}>`
}

/** Serialises the children of a container: the inner HTML of the live root. */
export const serializeChildren = (children: ReadonlyArray<LiveNode>): string =>
	children.map(serializeNode).join('')
