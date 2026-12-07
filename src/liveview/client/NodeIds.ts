/**
 * The client's map between server node ids and the nodes it built or adopted,
 * in both directions. The reverse direction is what lets a removal find the
 * ids of a whole subtree: text nodes carry no attribute to read an id from,
 * and an element's `data-lv` is a rendering detail, not the record.
 */
export class NodeIds<N extends TreeNode<N>> {
	private readonly byId = new Map<number, N>()
	private ids = new WeakMap<N, number>()

	bind(id: number, node: N): void {
		this.byId.set(id, node)
		this.ids.set(node, id)
	}

	node(id: number): N | undefined {
		return this.byId.get(id)
	}

	/** Forgets `node` and every descendant it holds, and returns their ids, so
	 * the caller can drop what it keeps per id. A late op addressed to one of
	 * them then finds nothing instead of a detached node. */
	forget(node: N): ReadonlyArray<number> {
		const forgotten: Array<number> = []
		const walk = (current: N): void => {
			const id = this.ids.get(current)
			if (id !== undefined) {
				forgotten.push(id)
				this.byId.delete(id)
				this.ids.delete(current)
			}
			for (const child of current.childNodes) walk(child)
		}
		walk(node)
		return forgotten
	}

	clear(): void {
		this.byId.clear()
		this.ids = new WeakMap()
	}
}

/** The part of a DOM node the map walks. */
export interface TreeNode<N> {
	readonly childNodes: Iterable<N>
}
