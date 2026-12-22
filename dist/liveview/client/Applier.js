import { NodeIds } from './NodeIds.js';
import { fieldState, noteKey, payloadOf } from './Payload.js';
import { isMountOp, Widgets } from './Widgets.js';
const JSON_SAFE = (value) => {
    try {
        JSON.stringify(value);
        return true;
    }
    catch {
        return false;
    }
};
export class LiveClient {
    url;
    nodes = new NodeIds();
    preventDefault = new Map();
    /** The event names each node listens for: repeated `events` ops must not
     * stack duplicates, or a browser sends one message per repeat. */
    listening = new Map();
    /** Local echo (spec 6.4). While an edit is unacknowledged, a server write of a
     * value the user already typed must not be applied: at any RTT above a few
     * milliseconds it rewinds the field and loses keystrokes. `?echo=0` turns it
     * off, so the difference can be measured. */
    echo = new URLSearchParams(globalThis.location?.search ?? '').get('echo') !== '0';
    /** Reconnect state: the last sequence applied, and whether to keep trying.
     * The server resumes from `seq`, so the client must not resend a hello with
     * a stale sequence or the replay would duplicate ops. */
    socket;
    lastSeq = 0;
    stopped = false;
    retries = 0;
    reconnectTimer;
    /** Events fired between first paint and an open socket. Dropping them would
     * make the page look interactive before it is, and lose the first click. */
    outbox = [];
    /** Per node and property, the values this client sent and has not seen
     * acknowledged. Keyed `${id}:${prop}` so `value` and `checked` never mix. */
    pending = new Map();
    /** Whether the page's markup has been mapped to ids. */
    adopted = false;
    widgets;
    constructor(url, mounts) {
        this.url = url;
        this.widgets = new Widgets(mounts, (message) => this.send(JSON.stringify(message)), (message, cause) => console.error(`liveview: ${message}`, cause ?? ''));
    }
    start() {
        // A matched hello discards the buffered `ready`, so adopt from the page
        // before asking: otherwise the first patch would address nodes the client
        // never mapped.
        const bootstrap = window.__lv;
        if (bootstrap !== undefined && !this.adopted) {
            this.adoptPage(bootstrap.root);
        }
        this.connect();
    }
    /** Opens (or reopens) the socket. The session id lives in the URL, so a
     * reconnect lands on the same entity; `seq` tells it what was already seen. */
    connect() {
        const socket = new WebSocket(this.url);
        this.socket = socket;
        socket.addEventListener('open', () => {
            this.retries = 0;
            socket.send(JSON.stringify({
                type: 'hello',
                gen: window.__lv?.gen ?? 0,
                seq: this.lastSeq,
                ...(window.__lv?.user === undefined ? {} : { user: window.__lv.user }),
            }));
            for (const message of this.outbox.splice(0))
                socket.send(message);
        });
        socket.addEventListener('message', (message) => {
            const frame = JSON.parse(message.data);
            if (frame.type === 'ready' && !this.adopted) {
                this.containerId = frame.root;
                // With SSR the page already holds the nodes; adopt them and tell the
                // server which generation they came from. Without it, only the
                // container exists and the ops build the rest.
                if (window.__lv !== undefined)
                    this.adoptPage(frame.root);
                else {
                    this.adoptRoot(frame.root);
                    this.adopted = true;
                }
            }
            if (frame.type === 'ops')
                this.apply(frame.ops);
            if (frame.type === 'reset')
                this.resetTree();
            if (frame.type === 'error') {
                this.stopped = true;
                this.showDead();
            }
            if (frame.type === 'bye')
                this.stopped = true;
            if (frame.seq !== undefined && frame.seq > this.lastSeq) {
                this.lastSeq = frame.seq;
            }
        });
        socket.addEventListener('close', () => {
            this.widgets.disconnected();
            if (!this.stopped)
                this.scheduleReconnect();
        });
    }
    /** Retries with a capped backoff. A replaced session (`bye`) or a fatal
     * error stops for good; a dropped socket does not. */
    scheduleReconnect() {
        if (this.reconnectTimer !== undefined)
            return;
        const delay = Math.min(250 * 2 ** this.retries, 5_000);
        this.retries++;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = undefined;
            if (!this.stopped)
                this.connect();
        }, delay);
    }
    /** A fresh tree: drop every id except the container, clear the container,
     * and rebuild from the ops that follow. */
    resetTree() {
        this.widgets.stopAll();
        const root = document.getElementById('app');
        if (root !== null)
            root.replaceChildren();
        this.nodes.clear();
        if (root !== null)
            this.nodes.bind(this.containerId, root);
        this.preventDefault.clear();
        this.listening.clear();
        this.pending.clear();
    }
    /** The session exceeded its restart budget; the socket closes next. */
    showDead() {
        this.widgets.stopAll();
        const root = document.getElementById('app');
        if (root === null)
            return;
        root.replaceChildren();
        const note = document.createElement('p');
        note.className = 'lv-failed';
        note.textContent = 'The view could not stay up — reload to start a new session.';
        root.appendChild(note);
    }
    containerId = 0;
    /** Adopts the server's first paint: map ids, rebuild text nodes, attach the
     * handlers the markup could not carry. */
    adoptPage(root) {
        this.adoptRoot(root);
        for (const element of document.querySelectorAll('[data-lv]')) {
            const id = Number(element.dataset.lv);
            if (!Number.isNaN(id))
                this.nodes.bind(id, element);
        }
        const container = document.getElementById('app') ?? document.body;
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_COMMENT);
        const markers = [];
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            if (/^lv:\d+$/.test(node.data))
                markers.push(node);
        }
        for (const marker of markers) {
            const id = Number(marker.data.slice(3));
            const following = marker.nextSibling;
            // An empty text node leaves no node in HTML, so create it where it
            // belongs; otherwise a later setText would address nothing.
            const text = following !== null && following.nodeType === Node.TEXT_NODE
                ? following
                : marker.parentNode?.insertBefore(document.createTextNode(''), marker.nextSibling);
            if (text !== undefined && text !== null)
                this.nodes.bind(id, text);
            marker.remove();
        }
        for (const [id, prevent] of window.__lv?.events ?? []) {
            this.preventDefault.set(id, prevent);
            const node = this.nodes.node(id);
            if (node instanceof Element)
                this.listen(id, node, prevent);
        }
        this.adopted = true;
        for (const [mid, id, name, args, seq] of window.__lv?.mounts ?? []) {
            this.applyOp({ op: 'mount', mid, id, name, args, seq });
        }
        this.apply(window.__lv?.commands ?? []);
    }
    /** Registers the client's own root element under the server's container id. */
    adoptRoot(id) {
        this.containerId = id;
        const root = document.getElementById('app');
        if (root !== null)
            this.nodes.bind(id, root);
    }
    apply(ops) {
        for (const op of ops)
            this.applyOp(op);
    }
    applyOp(op) {
        if (isMountOp(op))
            return this.widgets.apply(op, (id) => this.nodes.node(id));
        switch (op.op) {
            case 'create': {
                const node = document.createElement(op.tag);
                node.dataset.lv = String(op.id);
                this.nodes.bind(op.id, node);
                break;
            }
            case 'createText': {
                this.nodes.bind(op.id, document.createTextNode(op.text));
                break;
            }
            case 'setText': {
                const node = this.nodes.node(op.id);
                if (node !== undefined && node.nodeType === Node.TEXT_NODE) {
                    node.textContent = op.text;
                }
                break;
            }
            case 'setAttr': {
                const node = this.nodes.node(op.id);
                if (node instanceof Element) {
                    if (op.value === null)
                        node.removeAttribute(op.name);
                    else
                        node.setAttribute(op.name, op.value);
                }
                break;
            }
            case 'setProp': {
                const node = this.nodes.node(op.id);
                if (node === undefined || !JSON_SAFE(op.value))
                    break;
                if (this.echo &&
                    (op.name === 'value' || op.name === 'checked') &&
                    this.suppressEcho(op.id, op.name, op.value)) {
                    break;
                }
                this.writeProp(node, op.name, op.value);
                break;
            }
            case 'insert': {
                const parent = this.nodes.node(op.parent);
                const node = this.nodes.node(op.id);
                const before = op.before === null ? null : this.nodes.node(op.before);
                if (parent !== undefined && node !== undefined) {
                    parent.insertBefore(node, before ?? null);
                }
                break;
            }
            case 'remove': {
                const node = this.nodes.node(op.id);
                if (node !== undefined) {
                    // Same pruning rule as the server: drop the subtree from the id
                    // maps so no late event or patch touches a detached node.
                    const forgotten = this.nodes.forget(node);
                    this.widgets.stopOn(forgotten);
                    for (const id of forgotten) {
                        this.preventDefault.delete(id);
                        this.listening.delete(id);
                        this.pending.delete(id + ':value');
                        this.pending.delete(id + ':checked');
                    }
                    node.parentNode?.removeChild(node);
                }
                break;
            }
            case 'events': {
                const node = this.nodes.node(op.id);
                this.preventDefault.set(op.id, op.preventDefault);
                if (node instanceof Element) {
                    this.listen(op.id, node, op.preventDefault);
                }
                break;
            }
            case 'command': {
                const node = this.nodes.node(op.id);
                // Effect UI's commands take an HTML or an SVG element.
                if (node instanceof HTMLElement || node instanceof SVGElement) {
                    runCommand(node, op.name, op.options);
                }
                break;
            }
        }
    }
    /** Attaches one listener per (node, event name). Called for the events op and
     * for adoption; `listening` makes a repeat a no-op. */
    listen(id, node, prevent) {
        const names = this.listening.get(id) ?? new Set();
        this.listening.set(id, names);
        for (const name of Object.keys(prevent)) {
            if (names.has(name))
                continue;
            names.add(name);
            node.addEventListener(name, (event) => {
                if (name === 'keydown' || name === 'keyup')
                    noteKey(event);
                if (name === 'pointerdown') {
                    fieldState.lastPointer =
                        event.pointerType ?? '';
                }
                this.forward(node, name, event);
            });
        }
    }
    forward(node, name, event) {
        const id = Number(node.dataset.lv);
        if (Number.isNaN(id))
            return;
        if (this.preventDefault.get(id)?.[name] === true)
            event.preventDefault();
        // The browser host gives an event to the innermost handler only. Per-node
        // listeners would fire one message per handler-bearing ancestor, so the
        // first (innermost) forward stops the bubbling.
        event.stopPropagation();
        const target = event.target ?? node;
        const targetId = target instanceof Element ? Number(target.dataset.lv) : id;
        const targetIdSafe = Number.isNaN(targetId) ? id : targetId;
        const payload = payloadOf(name, event, target, node);
        // IME: skip intermediate composition input. The final non-composing `input`
        // carries the committed text, so nothing is lost and no round trip is spent
        // on states the user never intended (spec 6.4).
        if (name === 'input' &&
            typeof payload === 'object' &&
            payload !== null &&
            payload.composing === true) {
            return;
        }
        if (this.echo && (name === 'input' || name === 'change')) {
            const control = payload;
            if (typeof control?.value === 'string') {
                this.rememberEdit(targetIdSafe, 'value', control.value);
            }
            if (typeof control?.checked === 'boolean') {
                this.rememberEdit(targetIdSafe, 'checked', control.checked);
            }
        }
        const message = {
            type: 'event',
            target: targetIdSafe,
            event: name,
            payload,
        };
        if (!JSON_SAFE(message.payload))
            return;
        this.send(JSON.stringify(message));
    }
    /** Sends now, or queues for the next socket; false when the queue is full. */
    send(wire) {
        if (this.socket?.readyState === WebSocket.OPEN) {
            this.socket.send(wire);
            return true;
        }
        if (this.outbox.length >= 64)
            return false;
        // The page paints before the socket opens, and a dropped socket
        // reconnects; a click or a widget's result still counts.
        this.outbox.push(wire);
        return true;
    }
    /** Records an edit, so its echo is skipped when the server answers. */
    rememberEdit(id, prop, value) {
        const key = `${id}:${prop}`;
        const sent = this.pending.get(key);
        if (sent === undefined)
            this.pending.set(key, [value]);
        else {
            sent.push(value);
            // A field whose answer never arrives must not suppress forever.
            if (sent.length > 32)
                sent.splice(0, sent.length - 32);
        }
    }
    /** True when the write is the server acknowledging a value we already show.
     * Dropping the oldest entries up to the match keeps rapid keystrokes ordered:
     * an answer to an older keystroke is stale, not a correction. */
    suppressEcho(id, prop, value) {
        const key = `${id}:${prop}`;
        const typed = this.pending.get(key);
        if (typed === undefined)
            return false;
        const at = typed.indexOf(value);
        if (at === -1) {
            // Not one of ours: a server-side change or a rejection. Apply it.
            this.pending.delete(key);
            return false;
        }
        typed.splice(0, at + 1);
        if (typed.length === 0)
            this.pending.delete(key);
        return true;
    }
    /** Sets a property, keeping the caret where the user left it when the write
     * lands in the field they are typing in. */
    writeProp(node, name, value) {
        const field = node;
        const caret = name === 'value' &&
            document.activeElement === node &&
            typeof field.selectionStart === 'number'
            ? field.selectionStart
            : null;
        node[name] = value;
        if (caret !== null) {
            const end = String(field.value ?? '').length;
            field.setSelectionRange(Math.min(caret, end), Math.min(caret, end));
        }
    }
}
/** Performs an element command the server recorded (client-hooks.md §6), as
 * Effect UI's browser host does. `options` is `null` when the call had none. */
const runCommand = (element, name, options) => {
    switch (name) {
        case 'focus':
            return element.focus((options ?? undefined));
        case 'blur':
            return element.blur();
        case 'scrollIntoView':
            return element.scrollIntoView((options ?? undefined));
        case 'select': {
            const field = element;
            const range = options;
            try {
                if (range === null)
                    field.select();
                else
                    field.setSelectionRange(range.start, range.end ?? range.start);
            }
            catch {
                // Thrown by a type without a selection, such as `email`.
            }
            return;
        }
    }
};
