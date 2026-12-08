/**
 * Server-side HTML for a live tree: the first paint the client adopts.
 *
 * Every element carries `data-lv="<id>"`, and every text node is preceded by a
 * comment holding its id (`<!--lv:7-->text`), because a text node cannot hold
 * an attribute and wrapping it changes layout and selectors. The client maps
 * both back to node ids on load, so the first patch can address nodes the
 * browser already has instead of rebuilding them.
 *
 * Props that a browser reflects into markup (`value`, `checked`, `selected`,
 * `disabled`, `open`) are written as attributes so a controlled field paints
 * with the right state. Other props stay client-side: they are not serialisable
 * in general, and `setProp` re-applies them on the first patch anyway.
 */
import type { LiveNode } from './Host.ts';
/** Serialises a node and its subtree. */
export declare const serializeNode: (node: LiveNode) => string;
/** Serialises the children of a container: the inner HTML of the live root. */
export declare const serializeChildren: (children: ReadonlyArray<LiveNode>) => string;
