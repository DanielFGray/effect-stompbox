/**
 * Faithful port of Effect UI's `html/internal/payload.ts` for the event
 * families the LiveView client forwards: pointer-like clicks, keydown/keyup,
 * input/change, compositionend and submit. Payload shapes are a convention,
 * not Schemas (see wire-protocol spec §6.2), so the client must produce what
 * a browser host would have produced or handlers silently do nothing.
 */
import { nonTextInputTypes } from './Editable.js';
const HTML = 'http://www.w3.org/1999/xhtml';
const pointerTypeOf = (event) => {
    const type = event.pointerType;
    return type === 'mouse' || type === 'touch' || type === 'pen' || type === ''
        ? type
        : undefined;
};
const modifiers = (event) => {
    const e = event;
    return {
        shift: e.shiftKey === true,
        ctrl: e.ctrlKey === true,
        alt: e.altKey === true,
        meta: e.metaKey === true,
    };
};
/** The `pointerType` of a click-like event, as `pressedWith` decides upstream:
 * a `detail: 0` click or a pointer event with an empty type came from no
 * pointer; otherwise the last `pointerdown` names the pointer, defaulting to
 * the event's own type, then `"mouse"`. */
const pressedWith = (name, event, last) => {
    const own = pointerTypeOf(event);
    if (own === '' || (name === 'click' && event.detail === 0)) {
        return '';
    }
    return (name.startsWith('pointer') ? own : (last ?? own)) ?? 'mouse';
};
export const fieldState = { lastPointer: '' };
/**
 * The pure core of the submit payload: FormData → the documented
 * `{fields, entries}` shape. Unit-testable without a DOM, and the one place
 * a shape regression would silently dead-end a handler.
 */
export const formFieldsOf = (data) => {
    // No prototype, so fields named `constructor` or `__proto__` are kept like any other.
    const fields = Object.create(null);
    const entries = [];
    data.forEach((value, name) => {
        if (typeof value !== 'string')
            return;
        entries.push([name, value]);
        if (!Object.hasOwn(fields, name))
            fields[name] = value;
    });
    return { fields, entries };
};
const fieldsOf = (form, submitter) => {
    let data;
    try {
        data = new FormData(form, submitter);
    }
    catch {
        data = new FormData(form);
    }
    return formFieldsOf(data);
};
const noSelection = { selectionStart: null, selectionEnd: null };
const selectionOf = (target) => {
    const field = target;
    const tag = field?.localName;
    if (tag !== 'input' && tag !== 'textarea')
        return noSelection;
    try {
        const start = field.selectionStart;
        const end = field.selectionEnd;
        return typeof start === 'number' && typeof end === 'number'
            ? { selectionStart: start, selectionEnd: end }
            : noSelection;
    }
    catch {
        // Older browsers throw, rather than return `null`, for an input type without a selection.
        return noSelection;
    }
};
export const isEditable = (target) => {
    const element = target;
    if (element?.namespaceURI === HTML) {
        const tag = element.localName;
        if (tag === 'textarea' || tag === 'select')
            return true;
        if (tag === 'input') {
            return !nonTextInputTypes.has(element.type);
        }
    }
    return element?.isContentEditable === true;
};
/** The payload of `input` and `change` from `source`, the control that changed. */
const controlPayload = (source, event) => {
    const control = source;
    const e = event;
    const composing = e?.isComposing === true;
    const inputType = typeof e?.inputType === 'string' ? e.inputType : '';
    const edit = { composing, inputType, ...selectionOf(control) };
    return control.localName === 'input'
        ? {
            value: control.value,
            checked: control.checked === true,
            files: [],
            ...edit,
        }
        : { value: String(control.value ?? ''), ...edit };
};
const composingCodes = new Set();
// Cache the result after releasing the key so all listeners of the event agree.
const composingKeyups = new WeakSet();
// Safari reports the key that ends a composition with `isComposing` false and `keyCode` 229.
const isComposingKey = (event) => event.isComposing === true || event.keyCode === 229;
// Observe releases outside the host too, since focus can move while a key is held.
// Window blur clears pending keys whose releases may occur in another window or frame.
let watched = null;
const watch = (view) => {
    if (view === watched)
        return;
    watched?.removeEventListener('keyup', noteKey, true);
    watched?.removeEventListener('blur', forgetKeys);
    view?.addEventListener('keyup', noteKey, true);
    view?.addEventListener('blur', forgetKeys);
    watched = view;
};
const forgetKeys = () => {
    composingCodes.clear();
    watch(null);
};
/**
 * Preserves `composing: true` for a commit key released after `compositionend`.
 * Call for both keydown and keyup before reading the event payload.
 */
export const noteKey = (event) => {
    const e = event;
    if (!e.code)
        return;
    if (e.type === 'keydown' && isComposingKey(e)) {
        const node = event.target;
        watch((node.ownerDocument ?? node).defaultView ?? null);
        composingCodes.add(e.code);
        return;
    }
    // Auto-repeat after compositionend still belongs to the held commit key.
    if (e.type === 'keydown' && e.repeat)
        return;
    if (composingCodes.delete(e.code)) {
        if (e.type === 'keyup')
            composingKeyups.add(event);
        if (composingCodes.size === 0)
            watch(null);
    }
};
/** Builds the payload a handler gets: plain data, JSON-safe, read from the
 * event and the elements involved. Files are stripped — the wire cannot carry
 * them (docs/liveview/wire-protocol.md §6.2). */
export const payloadOf = (name, event, target, element) => {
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
            const e = event;
            return {
                button: e.button ?? 0,
                x: e.clientX ?? 0,
                y: e.clientY ?? 0,
                ...modifiers(event),
                pointerId: e.pointerId ?? -1,
                pointerType: pressedWith(name, event, fieldState.lastPointer),
            };
        }
        case 'keydown':
        case 'keyup': {
            const e = event;
            return {
                key: e.key ?? '',
                code: e.code ?? '',
                ...modifiers(event),
                composing: isComposingKey(e) || composingKeyups.has(event),
                repeat: e.repeat === true,
                editable: isEditable(event.composedPath()[0] ?? target),
                ...selectionOf(target),
            };
        }
        case 'input':
        case 'change':
            return controlPayload(fieldOf(target, element), event);
        case 'compositionend':
            return { value: String(fieldOf(target, element).value ?? '') };
        case 'submit': {
            const form = (element.localName === 'form' ? element : target);
            return fieldsOf(form, event.submitter ?? null);
        }
        default:
            return {};
    }
};
const fieldOf = (target, element) => (target !== null && 'value' in target
    ? target
    : element);
