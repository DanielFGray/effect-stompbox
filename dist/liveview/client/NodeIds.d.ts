/**
 * The client's map between server node ids and the nodes it built or adopted,
 * in both directions. The reverse direction is what lets a removal find the
 * ids of a whole subtree: text nodes carry no attribute to read an id from,
 * and an element's `data-lv` is a rendering detail, not the record.
 */
export declare class NodeIds<N extends TreeNode<N>> {
    private readonly byId;
    private ids;
    bind(id: number, node: N): void;
    node(id: number): N | undefined;
    /** Forgets `node` and every descendant it holds, and returns their ids, so
     * the caller can drop what it keeps per id. A late op addressed to one of
     * them then finds nothing instead of a detached node. */
    forget(node: N): ReadonlyArray<number>;
    clear(): void;
}
/** The part of a DOM node the map walks. */
export interface TreeNode<N> {
    readonly childNodes: Iterable<N>;
}
