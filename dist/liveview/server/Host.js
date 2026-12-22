import { Renderer, View } from 'effect/ui';
import { Html } from 'effect/ui/html';
import { makeMountTable } from './Mounts.js';
export const makeLiveHost = (emit, registry = new Map()) => {
    let nextId = 0;
    const byId = new Map();
    let buffer = [];
    /** Commit generation: how many frames have emitted. The SSR page embeds
     * the generation at serialization; a hello that matches means the adopted
     * DOM is current. */
    let generation = 0;
    const record = (op) => {
        buffer.push(op);
    };
    const flush = () => {
        if (buffer.length === 0)
            return;
        const ops = buffer;
        buffer = [];
        generation++;
        emit({ type: 'ops', ops });
    };
    // Mount starts, mount ends and commands are recorded outside a render, after
    // the commit that would have carried them; they leave in a frame of their own.
    let flushQueued = false;
    const flushSoon = () => {
        if (flushQueued)
            return;
        flushQueued = true;
        queueMicrotask(() => {
            flushQueued = false;
            flush();
        });
    };
    const mounts = makeMountTable({ registry, record, flushSoon });
    let earlyCommands = [];
    const command = (name) => (element, options) => {
        const op = {
            op: 'command',
            id: element.id,
            name,
            options: jsonOf(options),
        };
        record(op);
        earlyCommands?.push(op);
        flushSoon();
    };
    const htmlHost = {
        focus: command('focus'),
        blur: command('blur'),
        scrollIntoView: command('scrollIntoView'),
        select: command('select'),
        measure: () => refuse('measure'),
        requestSubmit: () => refuse('requestSubmit'),
        showPicker: () => refuse('showPicker'),
    };
    const acquire = (node) => {
        byId.set(node.id, node);
        return node;
    };
    const makeNode = (node) => acquire({
        ...node,
        wireEvents: undefined,
        id: ++nextId,
        children: [],
        parent: undefined,
    });
    const container = makeNode({
        tag: '#container',
        text: undefined,
        attrs: {},
        props: {},
        events: undefined,
    });
    const indexOfBefore = (parent, ref) => ref === undefined || ref === null
        ? parent.children.length
        : Math.max(0, parent.children.indexOf(ref));
    /** Removes a node and every descendant from the id map: a late event must
     * never dispatch into a detached subtree. */
    const prune = (node) => {
        byId.delete(node.id);
        for (const child of node.children)
            prune(child);
        node.children = [];
    };
    const host = {
        elements: [Html.name],
        controlled: new Set(['value', 'checked', 'selected', 'open']),
        runsMounts: mounts.runsMounts,
        createElement: (tag) => {
            const node = makeNode({
                tag,
                text: undefined,
                attrs: {},
                props: {},
                events: undefined,
            });
            record({ op: 'create', id: node.id, tag });
            return node;
        },
        createText: (text) => {
            const node = makeNode({
                tag: undefined,
                text,
                attrs: {},
                props: {},
                events: undefined,
            });
            record({ op: 'createText', id: node.id, text });
            return node;
        },
        setText: (node, text) => {
            node.text = text;
            record({ op: 'setText', id: node.id, text });
        },
        setAttr: (node, name, value) => {
            node.attrs[name] = value;
            record({
                op: 'setAttr',
                id: node.id,
                name,
                value: value ?? null,
            });
        },
        setProp: (node, name, value) => {
            node.props[name] = value;
            record({ op: 'setProp', id: node.id, name, value: jsonOf(value) });
        },
        insertBefore: (parent, node, ref) => {
            const at = indexOfBefore(parent, ref);
            parent.children.splice(at, 0, node);
            node.parent = parent;
            record({
                op: 'insert',
                parent: parent.id,
                id: node.id,
                before: ref === undefined || ref === null ? null : ref.id,
            });
        },
        remove: (node) => {
            const parent = node.parent;
            if (parent !== undefined) {
                const index = parent.children.indexOf(node);
                if (index >= 0)
                    parent.children.splice(index, 1);
            }
            node.parent = undefined;
            prune(node);
            record({ op: 'remove', id: node.id });
        },
        parentOf: (node) => node.parent,
        nextOf: (node) => {
            const parent = node.parent;
            if (parent === undefined)
                return undefined;
            const index = parent.children.indexOf(node);
            return parent.children[index + 1];
        },
        setEvents: (node, handlers, dispatch, options) => {
            node.events = { handlers, options, dispatch };
            const names = Object.keys(handlers);
            // The client needs the event names (to listen) and enough of the
            // options to honor them locally (to preventDefault). Carried verbatim,
            // JSON-safe: EventOptions is an open type vocabulary packages extend.
            //
            // The default rule mirrors the browser host: `preventDefault: "always"`
            // prevents before dispatch; plain `true` lets the handler decide via
            // onMessage, so a deferred handler (a function or a layered part) that
            // returns undefined must NOT have its default swallowed client-side.
            // `submit` always cancels, as the browser host does.
            const eventOptions = {};
            const preventDefault = {};
            for (const name of names) {
                const option = options[name];
                const handler = handlers[name];
                const deferred = typeof handler === 'function' ||
                    handler?.['~fire'] !== undefined;
                eventOptions[name] = option ?? {};
                preventDefault[name] =
                    name === 'submit' ||
                        option?.preventDefault === 'always' ||
                        (option?.preventDefault === true && !deferred);
            }
            record({
                op: 'events',
                id: node.id,
                eventOptions,
                preventDefault,
            });
            // Stored for the SSR snapshot and the events table, so the wire shape
            // is derived exactly once, here.
            node.wireEvents = { eventOptions, preventDefault };
        },
        commit: () => {
            mounts.commit();
            flush();
        },
    };
    const dispatchAt = (targetId, event, payload) => {
        const target = byId.get(targetId);
        if (target === undefined)
            return false;
        // Walk from the target up, innermost first, like composedPath: the
        // innermost node holding a handler for this event dispatches it.
        let current = target;
        while (current !== undefined) {
            const events = current.events;
            const handler = events?.handlers[event];
            if (events !== undefined && handler !== undefined) {
                // preventDefault ran on the client; the server-side onMessage hook
                // has nothing left to cancel.
                return events.dispatch(event, handler, payload);
            }
            current = current.parent;
        }
        return false;
    };
    return {
        host,
        container,
        get roots() {
            return container.children;
        },
        generation: () => generation,
        snapshot: () => {
            const ops = [];
            const wireOf = (node) => node.wireEvents === undefined
                ? undefined
                : {
                    op: 'events',
                    id: node.id,
                    eventOptions: node.wireEvents.eventOptions,
                    preventDefault: node.wireEvents.preventDefault,
                };
            const walk = (node, parent) => {
                if (node.tag !== undefined) {
                    ops.push({ op: 'create', id: node.id, tag: node.tag });
                }
                else {
                    ops.push({ op: 'createText', id: node.id, text: node.text ?? '' });
                }
                for (const [name, value] of Object.entries(node.attrs)) {
                    ops.push({ op: 'setAttr', id: node.id, name, value: value ?? null });
                }
                for (const [name, value] of Object.entries(node.props)) {
                    ops.push({ op: 'setProp', id: node.id, name, value: jsonOf(value) });
                }
                const events = wireOf(node);
                if (events !== undefined)
                    ops.push(events);
                // Children replay in order, each appended after the one before.
                ops.push({ op: 'insert', parent, id: node.id, before: null });
                for (const child of node.children)
                    walk(child, node.id);
                // A body starts on its node once the node's subtree is in place.
                ops.push(...mounts.mountOps(node));
            };
            for (const child of container.children)
                walk(child, container.id);
            return ops;
        },
        eventsTable: () => {
            const table = [];
            const walk = (node) => {
                if (node.wireEvents !== undefined) {
                    table.push([node.id, { ...node.wireEvents.preventDefault }]);
                }
                for (const child of node.children)
                    walk(child);
            };
            for (const child of container.children)
                walk(child);
            return table;
        },
        dropTree: () => {
            for (const child of container.children)
                prune(child);
            container.children = [];
        },
        dispatchAt,
        mounts,
        htmlHost,
        takeEarlyCommands: () => earlyCommands?.splice(0) ?? [],
        endEarlyCommands: () => {
            const taken = earlyCommands ?? [];
            earlyCommands = undefined;
            return taken;
        },
    };
};
/** The wire is JSON-only: a value that does not serialize stays server-side
 * and the client receives null. Html vocabulary props and command options are
 * plain data, so this only guards against a vocabulary this host does not know. */
const jsonOf = (value) => {
    try {
        return JSON.parse(JSON.stringify(value ?? null));
    }
    catch {
        return null;
    }
};
/** `Html.Host` members that return a value at once: a round trip cannot. */
const refuse = (command) => {
    throw new Error(`Html.Host.${command} returns a value at once, which a liveview client cannot answer ` +
        `over the wire. Use a LiveMount that does the work in the browser and sends the result ` +
        `(docs/liveview/client-hooks.md §6).`);
};
