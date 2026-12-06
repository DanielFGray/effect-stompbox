import { describe, expect, it } from '@effect/vitest'
import { Predicate, Result } from 'effect'

import { decodePayload } from '../../src/liveview/server/Payload.ts'

const decode = (event: string, payload: unknown) => decodePayload(event, payload)

describe('decodePayload', () => {
	it('accepts the documented submit shape', () => {
		const result = decode('submit', {
			fields: { draft: 'wire note' },
			entries: [['draft', 'wire note']],
		})
		expect(Result.isSuccess(result)).toBe(true)
	})

	it('rejects the flat FormData record the applier used to send', () => {
		// This is the bug that shipped once: a handler reads `fields === undefined`
		// and silently does nothing. The schema turns it into a rejected frame.
		const result = decode('submit', { draft: 'wrong shape' })
		expect(Result.isFailure(result)).toBe(true)
		if (Result.isFailure(result)) {
			expect(result.failure._tag).toBe('EventPayloadError')
			expect(result.failure.event).toBe('submit')
		}
	})

	it('accepts a click payload with the modifier keys the host produces', () => {
		expect(
			Result.isSuccess(
				decode('click', {
					button: 0,
					x: 12,
					y: 34,
					shift: false,
					ctrl: false,
					alt: false,
					meta: false,
					pointerId: -1,
					pointerType: '',
				}),
			),
		).toBe(true)
	})

	it('accepts a textarea payload without checked or files', () => {
		expect(
			Result.isSuccess(
				decode('input', {
					value: 'hi',
					composing: false,
					inputType: 'insertText',
					selectionStart: 2,
					selectionEnd: 2,
				}),
			),
		).toBe(true)
	})

	it('accepts an input payload with no files', () => {
		expect(
			Result.isSuccess(
				decode('input', {
					value: 'hi',
					checked: false,
					files: [],
					composing: false,
					inputType: 'insertText',
					selectionStart: 2,
					selectionEnd: 2,
				}),
			),
		).toBe(true)
	})

	it('strips files, which cannot cross the wire', () => {
		const decoded = decode('input', {
			value: '',
			checked: false,
			files: [{ name: 'x' }],
			composing: false,
			inputType: '',
			selectionStart: null,
			selectionEnd: null,
		})
		expect(Result.map(decoded, (d) => Predicate.hasProperty(d, 'files'))).toEqual(
			Result.succeed(false),
		)
	})

	it('keeps null selection for a field without one', () => {
		expect(
			Result.isSuccess(
				decode('keydown', {
					key: 'Enter',
					code: 'Enter',
					shift: false,
					ctrl: false,
					alt: false,
					meta: false,
					composing: false,
					repeat: false,
					editable: true,
					selectionStart: null,
					selectionEnd: null,
				}),
			),
		).toBe(true)
	})

	it('accepts an empty payload for an event outside the vocabulary', () => {
		expect(Result.isSuccess(decode('slotchange', {}))).toBe(true)
	})
})
