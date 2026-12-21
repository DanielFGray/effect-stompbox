export type PointerType = 'mouse' | 'touch' | 'pen' | '' | undefined;
export declare const fieldState: {
    lastPointer: PointerType;
};
/**
 * The pure core of the submit payload: FormData → the documented
 * `{fields, entries}` shape. Unit-testable without a DOM, and the one place
 * a shape regression would silently dead-end a handler.
 */
export declare const formFieldsOf: (data: FormData) => {
    fields: Record<string, string>;
    entries: Array<readonly [string, string]>;
};
export declare const isEditable: (target: EventTarget | null) => boolean;
/**
 * Preserves `composing: true` for a commit key released after `compositionend`.
 * Call for both keydown and keyup before reading the event payload.
 */
export declare const noteKey: (event: Event) => void;
/** Builds the payload a handler gets: plain data, JSON-safe, read from the
 * event and the elements involved. Files are stripped — the wire cannot carry
 * them (docs/liveview/wire-protocol.md §6.2). */
export declare const payloadOf: (name: string, event: Event, target: EventTarget | null, element: globalThis.Element) => unknown;
