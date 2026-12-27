import { describe, expect, it } from '@effect/vitest'
import { Result } from 'effect'

import { formFieldsOf, payloadOf } from '../../src/liveview/client/Payload.ts'
import { decodePayload } from '../../src/liveview/server/Payload.ts'

describe('formFieldsOf', () => {
	it('produces the documented {fields, entries} shape handlers read', () => {
		const data = new FormData()
		data.append('draft', 'hello')
		const result = formFieldsOf(data)
		expect(result.fields.draft).toBe('hello')
		expect(result.entries).toEqual([['draft', 'hello']])
	})

	it('keeps the first value per repeated field, and every entry', () => {
		const data = new FormData()
		data.append('tag', 'a')
		data.append('tag', 'b')
		const result = formFieldsOf(data)
		expect(result.fields.tag).toBe('a')
		expect(result.entries).toEqual([
			['tag', 'a'],
			['tag', 'b'],
		])
	})

	it('drops non-string values (Files) from both channels', () => {
		const data = new FormData()
		data.append('draft', 'text')
		data.append('file', new Blob(['x']))
		const result = formFieldsOf(data)
		expect(result.fields.draft).toBe('text')
		expect(Object.hasOwn(result.fields, 'file')).toBe(false)
		expect(result.entries).toEqual([['draft', 'text']])
	})

	it('keeps field names that collide with Object.prototype keys', () => {
		const data = new FormData()
		;(data.append as (name: string, value: string) => void)('constructor', '1')
		;(data.append as (name: string, value: string) => void)('__proto__', '2')
		const result = formFieldsOf(data)
		expect(result.fields['constructor']).toBe('1')
		expect(result.fields['__proto__']).toBe('2')
	})
})

describe('payloadOf', () => {
	const elementStub = (overrides: Record<string, unknown> = {}) =>
		({
			localName: 'div',
			hasAttribute: () => false,
			contains: () => false,
			matches: () => false,
			scrollTop: 0,
			scrollLeft: 0,
			returnValue: '',
			open: false,
			...overrides,
		}) as unknown as globalThis.Element

	const decode = (name: string, payload: unknown) => {
		const decoded = decodePayload(name, payload)
		expect(Result.isSuccess(decoded)).toBe(true)
		return Result.getOrThrow(decoded)
	}

	it('builds selectionchange payload matching server schema', () => {
		const el = elementStub({
			localName: 'input',
			selectionStart: 1,
			selectionEnd: 4,
		})
		expect(
			decode(
				'selectionchange',
				payloadOf('selectionchange', new Event('selectionchange'), el, el),
			),
		).toEqual({
			selectionStart: 1,
			selectionEnd: 4,
		})
	})

	it('builds paste payload with text only (no files)', () => {
		const el = elementStub()
		const event = Object.assign(new Event('paste'), {
			clipboardData: {
				getData: (type: string) => (type === 'text/plain' ? 'pasted' : ''),
			},
		})
		expect(decode('paste', payloadOf('paste', event, el, el))).toEqual({ text: 'pasted' })
	})

	it('builds toggle payload for details and popover elements', () => {
		const details = elementStub({ localName: 'details', open: true })
		expect(
			decode('toggle', payloadOf('toggle', new Event('toggle'), details, details)),
		).toEqual({
			open: true,
			newState: 'open',
			oldState: 'closed',
		})

		const popover = elementStub({
			hasAttribute: (name: string) => name === 'popover',
			open: false,
		})
		const toggleEvent = Object.assign(new Event('toggle'), {
			newState: 'open',
			oldState: 'closed',
		})
		expect(decode('toggle', payloadOf('toggle', toggleEvent, popover, popover))).toEqual({
			open: true,
			newState: 'open',
			oldState: 'closed',
		})
	})

	it('builds close, cancel, and scroll payloads', () => {
		const dialog = elementStub({ localName: 'dialog', returnValue: 'ok' })
		expect(
			decode('close', payloadOf('close', new Event('close'), dialog, dialog)),
		).toEqual({
			returnValue: 'ok',
		})

		const cancelEvent = new Event('cancel', { cancelable: true })
		expect(decode('cancel', payloadOf('cancel', cancelEvent, dialog, dialog))).toEqual({
			cancelable: true,
		})

		const scroller = elementStub({ scrollTop: 42, scrollLeft: 7 })
		expect(
			decode('scroll', payloadOf('scroll', new Event('scroll'), scroller, scroller)),
		).toEqual({
			top: 42,
			left: 7,
		})
	})

	it('builds focus, blur, focusin, and focusout payloads', () => {
		const related = elementStub()
		const el = elementStub({
			contains: (node: unknown) => node === related,
			matches: (sel: string) => sel === ':focus-visible' || sel === ':disabled',
		})
		const focusEvent = Object.assign(new Event('focusin'), { relatedTarget: related })
		expect(decode('focus', payloadOf('focus', new Event('focus'), el, el))).toEqual({
			focusVisible: true,
		})
		expect(decode('blur', payloadOf('blur', new Event('blur'), el, el))).toEqual({
			disabled: true,
		})
		expect(decode('blur', payloadOf('blur', new Event('blur'), related, el))).toEqual({})
		expect(decode('focusin', payloadOf('focusin', focusEvent, el, el))).toEqual({
			within: true,
		})
		expect(decode('focusout', payloadOf('focusout', focusEvent, el, el))).toEqual({
			within: true,
			disabled: true,
		})
	})
})
