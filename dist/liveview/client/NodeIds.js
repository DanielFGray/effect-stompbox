/**
 * The client's map between server node ids and the nodes it built or adopted,
 * in both directions. The reverse direction is what lets a removal find the
 * ids of a whole subtree: text nodes carry no attribute to read an id from,
 * and an element's `data-lv` is a rendering detail, not the record.
 */
export class NodeIds {
    byId = new Map();
    ids = new WeakMap();
    bind(id, node) {
        this.byId.set(id, node);
        this.ids.set(node, id);
    }
    node(id) {
        return this.byId.get(id);
    }
    /** Forgets `node` and every descendant it holds, and returns their ids, so
     * the caller can drop what it keeps per id. A late op addressed to one of
     * them then finds nothing instead of a detached node. */
    forget(node) {
        const forgotten = [];
        const walk = (current) => {
            const id = this.ids.get(current);
            if (id !== undefined) {
                forgotten.push(id);
                this.byId.delete(id);
                this.ids.delete(current);
            }
            for (const child of current.childNodes)
                walk(child);
        };
        walk(node);
        return forgotten;
    }
    clear() {
        this.byId.clear();
        this.ids = new WeakMap();
    }
}
