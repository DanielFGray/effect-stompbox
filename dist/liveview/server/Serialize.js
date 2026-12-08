/** Elements with no end tag; serialising children into one would be invalid. */
const voidElements = new Set([
    'area',
    'base',
    'br',
    'col',
    'embed',
    'hr',
    'img',
    'input',
    'link',
    'meta',
    'source',
    'track',
    'wbr',
]);
/** Props a browser reflects into attributes, with their attribute form. */
const reflected = [
    ['value', 'value'],
    ['checked', 'checked'],
    ['selected', 'selected'],
    ['disabled', 'disabled'],
    ['open', 'open'],
];
const escapeText = (text) => text.replace(/[&<>]/g, (char) => char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;');
const escapeAttr = (value) => value.replace(/[&"<>]/g, (char) => char === '&' ? '&amp;' : char === '"' ? '&quot;' : char === '<' ? '&lt;' : '&gt;');
const booleanAttrs = new Set([
    'checked',
    'selected',
    'disabled',
    'open',
]);
const propAttrs = (node) => {
    let out = '';
    for (const [prop, attr] of reflected) {
        const value = node.props[prop];
        if (value === undefined)
            continue;
        if (booleanAttrs.has(attr)) {
            if (value === true || value === '')
                out += ` ${attr}=""`;
        }
        else if (typeof value === 'string' || typeof value === 'number') {
            out += ` ${attr}="${escapeAttr(String(value))}"`;
        }
    }
    return out;
};
const attrsOf = (node) => {
    let out = ` data-lv="${node.id}"`;
    for (const [name, value] of Object.entries(node.attrs)) {
        if (value === undefined)
            continue;
        // A view that sets data-lv itself must not shadow the node id.
        if (name === 'data-lv')
            continue;
        out += ` ${name}="${escapeAttr(value)}"`;
    }
    return out + propAttrs(node);
};
/** Serialises a node and its subtree. */
export const serializeNode = (node) => {
    if (node.tag === undefined) {
        return `<!--lv:${node.id}-->${escapeText(node.text ?? '')}`;
    }
    const open = `<${node.tag}${attrsOf(node)}>`;
    if (voidElements.has(node.tag.toLowerCase()))
        return open;
    return open + serializeChildren(node.children) + `</${node.tag}>`;
};
/** Serialises the children of a container: the inner HTML of the live root. */
export const serializeChildren = (children) => children.map(serializeNode).join('');
