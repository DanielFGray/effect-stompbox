/**
 * Faithful port of Effect UI's `html/internal/payload.ts` for the event
 * families the LiveView client forwards: pointer-like clicks, keydown/keyup,
 * input/change, compositionend and submit. Payload shapes are a convention,
 * not Schemas (see wire-protocol spec §6.2), so the client must produce what
 * a browser host would have produced or handlers silently do nothing.
 */
import { nonTextInputTypes } from './Editable.ts'

const HTML = 'http://www.w3.org/1999/xhtml'

export type PointerType = 'mouse' | 'touch' | 'pen' | '' | undefined

const pointerTypeOf = (event: Event): PointerType => {
	const type = (event as { readonly pointerType?: unknown }).pointerType
	return type === 'mouse' || type === 'touch' || type === 'pen' || type === ''
		? (type as PointerType)
		: undefined
}

const modifiers = (event: Event) => {
	const e = event as KeyboardEvent
	return {
		shift: e.shiftKey === true,
		ctrl: e.ctrlKey === true,
		alt: e.altKey === true,
		meta: e.metaKey === true,
	}
}

/** The `pointerType` of a click-like event, as `pressedWith` decides upstream:
 * a `detail: 0` click or a pointer event with an empty type came from no
 * pointer; otherwise the last `pointerdown` names the pointer, defaulting to
 * the event's own type, then `"mouse"`. */
const pressedWith = (name: string, event: Event, last: PointerType): PointerType => {
	const own = pointerTypeOf(event)
	if (own === '' || (name === 'click' && (event as MouseEvent).detail === 0)) {
		return ''
	}
	return (name.startsWith('pointer') ? own : (last ?? own)) ?? 'mouse'
}

export const fieldState = { lastPointer: '' as PointerType }

/**
 * The pure core of the submit payload: FormData → the documented
 * `{fields, entries}` shape. Unit-testable without a DOM, and the one place
 * a shape regression would silently dead-end a handler.
 */
export const formFieldsOf = (
	data: FormData,
): { fields: Record<string, string>; entries: Array<readonly [string, string]> } => {
	// No prototype, so fields named `constructor` or `__proto__` are kept like any other.
	const fields: Record<string, string> = Object.create(null)
	const entries: Array<readonly [string, string]> = []
	data.forEach((value, name) => {
		if (typeof value !== 'string') return
		entries.push([name, value])
		if (!Object.hasOwn(fields, name)) fields[name] = value
	})
	return { fields, entries }
}

const fieldsOf = (form: HTMLFormElement, submitter: HTMLElement | null) => {
	let data: FormData
	try {
		data = new FormData(form, submitter)
	} catch {
		data = new FormData(form)
	}
	return formFieldsOf(data)
}

const noSelection = { selectionStart: null, selectionEnd: null }

const selectionOf = (target: EventTarget | null) => {
	const field = target as HTMLInputElement | null
	const tag = (field as globalThis.Element | null)?.localName
	if (tag !== 'input' && tag !== 'textarea') return noSelection
	try {
		const start = field!.selectionStart
		const end = field!.selectionEnd
		return typeof start === 'number' && typeof end === 'number'
			? { selectionStart: start, selectionEnd: end }
			: noSelection
	} catch {
		// Older browsers throw, rather than return `null`, for an input type without a selection.
		return noSelection
	}
}

export const isEditable = (target: EventTarget | null): boolean => {
	const element = target as HTMLElement | null
	if (element?.namespaceURI === HTML) {
		const tag = element.localName
		if (tag === 'textarea' || tag === 'select') return true
		if (tag === 'input') {
			return !nonTextInputTypes.has((element as HTMLInputElement).type)
		}
	}
	return element?.isContentEditable === true
}

/** The payload of `input` and `change` from `source`, the control that changed. */
const controlPayload = (
	source: globalThis.Element,
	event: Event | undefined,
): unknown => {
	const control = source as HTMLInputElement
	const e = event as Partial<InputEvent> | undefined
	const composing = e?.isComposing === true
	const inputType = typeof e?.inputType === 'string' ? e.inputType : ''
	const edit = { composing, inputType, ...selectionOf(control) }
	return control.localName === 'input'
		? {
				value: control.value,
				checked: control.checked === true,
				files: [],
				...edit,
			}
		: { value: String(control.value ?? ''), ...edit }
}

const composingCodes = new Set<string>()
// Cache the result after releasing the key so all listeners of the event agree.
const composingKeyups = new WeakSet<Event>()

// Safari reports the key that ends a composition with `isComposing` false and `keyCode` 229.
const isComposingKey = (event: KeyboardEvent): boolean =>
	event.isComposing === true || (event as { readonly keyCode?: number }).keyCode === 229

// Observe releases outside the host too, since focus can move while a key is held.
// Window blur clears pending keys whose releases may occur in another window or frame.
let watched: Window | null = null
const watch = (view: Window | null): void => {
	if (view === watched) return
	watched?.removeEventListener('keyup', noteKey, true)
	watched?.removeEventListener('blur', forgetKeys)
	view?.addEventListener('keyup', noteKey, true)
	view?.addEventListener('blur', forgetKeys)
	watched = view
}
const forgetKeys = (): void => {
	composingCodes.clear()
	watch(null)
}

/**
 * Preserves `composing: true` for a commit key released after `compositionend`.
 * Call for both keydown and keyup before reading the event payload.
 */
export const noteKey = (event: Event): void => {
	const e = event as KeyboardEvent
	if (!e.code) return
	if (e.type === 'keydown' && isComposingKey(e)) {
		const node = event.target as Node
		watch((node.ownerDocument ?? (node as Document)).defaultView ?? null)
		composingCodes.add(e.code)
		return
	}
	// Auto-repeat after compositionend still belongs to the held commit key.
	if (e.type === 'keydown' && e.repeat) return
	if (composingCodes.delete(e.code)) {
		if (e.type === 'keyup') composingKeyups.add(event)
		if (composingCodes.size === 0) watch(null)
	}
}

/** Builds the payload a handler gets: plain data, JSON-safe, read from the
 * event and the elements involved. Files are stripped — the wire cannot carry
 * them (docs/liveview/wire-protocol.md §6.2). */
export const payloadOf = (
	name: string,
	event: Event,
	target: EventTarget | null,
	element: globalThis.Element,
): unknown => {
	switch (name) {
		case 'click':
		case 'dblclick':
		case 'contextmenu':
		case 'mousedown':
		case 'mouseup':
		case 'pointerdown':
		case 'pointermove':
		case 'pointerup':
		case 'pointercancel':
		case 'pointerenter':
		case 'pointerleave': {
			const e = event as PointerEvent
			return {
				button: e.button ?? 0,
				x: e.clientX ?? 0,
				y: e.clientY ?? 0,
				...modifiers(event),
				pointerId: e.pointerId ?? -1,
				pointerType: pressedWith(name, event, fieldState.lastPointer),
			}
		}
		case 'keydown':
		case 'keyup': {
			const e = event as KeyboardEvent
			return {
				key: e.key ?? '',
				code: e.code ?? '',
				...modifiers(event),
				composing: isComposingKey(e) || composingKeyups.has(event),
				repeat: e.repeat === true,
				editable: isEditable(event.composedPath()[0] ?? target),
				...selectionOf(target),
			}
		}
		case 'input':
		case 'change':
			return controlPayload(fieldOf(target, element), event)
		case 'compositionend':
			return { value: String(fieldOf(target, element).value ?? '') }
		case 'selectionchange':
			return selectionOf(element)
		case 'paste':
			return pastePayload(event)
		case 'submit': {
			const form = (element.localName === 'form' ? element : target) as HTMLFormElement
			return fieldsOf(form, (event as SubmitEvent).submitter ?? null)
		}
		case 'toggle': {
			const e = event as ToggleEvent
			const el = element as HTMLDetailsElement
			const open = element.hasAttribute('popover')
				? e.newState === 'open'
				: el.open === true
			const newState =
				e.newState === 'open' || e.newState === 'closed'
					? e.newState
					: open
						? 'open'
						: 'closed'
			const oldState =
				e.oldState === 'open' || e.oldState === 'closed'
					? e.oldState
					: newState === 'open'
						? 'closed'
						: 'open'
			return { open, newState, oldState }
		}
		case 'close':
			return { returnValue: (element as HTMLDialogElement).returnValue ?? '' }
		case 'cancel':
			return { cancelable: event.cancelable === true }
		case 'scroll':
			return {
				top: element.scrollTop ?? 0,
				left: element.scrollLeft ?? 0,
			}
		case 'focus':
			return { focusVisible: isFocusVisible(target) }
		case 'blur':
			return target === element ? { disabled: isDisabled(target) } : {}
		case 'focusin':
			return {
				within: containsTarget(element, (event as FocusEvent).relatedTarget ?? null),
			}
		case 'focusout':
			return {
				within: containsTarget(element, (event as FocusEvent).relatedTarget ?? null),
				disabled: isDisabled(target),
			}
		default:
			return {}
	}
}

const pastePayload = (event: Event) => {
	const e = event as ClipboardEvent
	let text = ''
	try {
		text = e.clipboardData?.getData('text/plain') ?? ''
	} catch {
		// Denied clipboard read yields empty text.
	}
	return { text }
}

const containsTarget = (
	element: globalThis.Element,
	target: EventTarget | null,
): boolean => {
	try {
		return element.contains(target as Node | null)
	} catch {
		return false
	}
}

const isDisabled = (target: EventTarget | null): boolean =>
	typeof (target as globalThis.Element | null)?.matches === 'function' &&
	(target as globalThis.Element).matches(':disabled')

const isFocusVisible = (target: EventTarget | null): boolean => {
	const element = target as globalThis.Element | null
	if (typeof element?.matches !== 'function') return true
	try {
		return element.matches(':focus-visible')
	} catch {
		return true
	}
}

const fieldOf = (target: EventTarget | null, element: globalThis.Element) =>
	(target !== null && 'value' in (target as object)
		? target
		: element) as HTMLInputElement
