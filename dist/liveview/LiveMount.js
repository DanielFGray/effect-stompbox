/**
 * Mounts a liveview session can run: an Effect UI mount definition that also
 * keeps what the published `Mount` type hides and a remote host needs, the
 * args Schema, a result Schema and the body (docs/liveview/client-hooks.md §3).
 *
 * The factory these return is a real Effect UI mount: views, `Mount.map`,
 * Scene tests and `BrowserHost` use it unchanged. A liveview server runs a
 * stand-in for it and the browser client runs the body.
 *
 * This module is imported by the browser bundle, so it imports no server code.
 */
import { Result, Schema, Stream } from 'effect';
import { Mount } from 'effect/ui';
/**
 * A mount whose body reports any number of results, such as an editor's
 * changes. The body requires no services: the browser runs it with no Layer.
 */
export const makeStream = (name, options, body) => define(name, options, body, Mount.makeStream(name, effectUiOptions(options), body));
/** Collects mounts by name. Two mounts with one name is a programming error. */
export const registry = (mounts) => {
    const byName = new Map();
    for (const mount of mounts) {
        const definition = mount[TypeId];
        if (byName.has(definition.name)) {
            throw new Error(`LiveMount.registry: two mounts are named ${definition.name}`);
        }
        byName.set(definition.name, definition);
    }
    return byName;
};
const TypeId = '~@danielfgray/stompbox/liveview/LiveMount';
const define = (name, options, body, factory) => Object.assign(factory, {
    [TypeId]: {
        name,
        // `factory.args` is the Struct Effect UI built from `options.args`.
        args: jsonCodec(factory.args),
        result: jsonCodec(options.result),
        body,
    },
});
/**
 * The options Effect UI's `Mount.makeStream` takes. Their types are computed
 * from `In`, which TypeScript cannot reduce while `In` is a type parameter,
 * so the caller casts the result to `never`.
 */
const effectUiOptions = (options) => ({
    ...(options.args === undefined ? {} : { args: options.args }),
    ...(options.paint === undefined ? {} : { paint: options.paint }),
});
const jsonCodec = (schema) => {
    const codec = Schema.toCodecJson(schema);
    return {
        encode: Schema.encodeUnknownResult(codec),
        decode: Schema.decodeUnknownResult(codec),
        equals: Schema.toEquivalence(schema),
    };
};
