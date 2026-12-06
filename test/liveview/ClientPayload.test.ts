import { describe, expect, it } from '@effect/vitest'

import { formFieldsOf } from '../../src/liveview/client/Payload.ts'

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
