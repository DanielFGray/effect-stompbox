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
import { Effect, Result, Schema, Stream } from 'effect'
import type { Command } from 'effect/ui'
import { Mount } from 'effect/ui'

/** What liveview reads from a `LiveMount` factory. */
export interface Definition<Args = any, A = any, Node = any> {
	readonly name: string
	readonly args: Codec<Args>
	readonly result: Codec<A>
	/** Whether the body reports any number of results (`makeStream`) or one (`make`). */
	readonly stream: boolean
	/** The body as a Stream of results, for `make` and `makeStream` alike. */
	readonly body: (
		node: Node,
		args: Args,
		changes: Stream.Stream<Args>,
	) => Stream.Stream<A>
}

/** A JSON codec for one Schema: what crosses the wire, both ways. */
export interface Codec<A> {
	readonly encode: (value: A) => Result.Result<unknown, Schema.SchemaError>
	readonly decode: (input: unknown) => Result.Result<A, Schema.SchemaError>
	/** The Schema's equivalence: Effect UI's own test for changed mount args. */
	readonly equals: (self: A, that: A) => boolean
}

/** An Effect UI mount factory that liveview can run. */
export type LiveMount<Args, A, Node> = Mount.Factory<Args, A, Node, never> & {
	readonly [TypeId]: Definition<Args, A, Node>
}

/** The options of `make` and `makeStream`: Effect UI's, plus the result Schema. */
export interface Options<In extends Command.ArgsInput, A, Node> {
	readonly args?: In | undefined
	/** Decodes a result arriving from the browser, which is untrusted input. */
	readonly result: Schema.Codec<A, any>
	readonly paint?: ((node: Node, args: Command.ArgsOf<In>) => void) | undefined
}

/**
 * A mount whose body reports any number of results, such as an editor's
 * changes. The body requires no services: the browser runs it with no Layer.
 */
export const makeStream = <
	const Name extends string,
	const In extends Command.ArgsInput = {},
	A = never,
	Node = unknown,
>(
	name: Name,
	options: Options<In, A, Node>,
	body: (
		node: Node,
		args: Command.ArgsOf<In>,
		changes: Stream.Stream<Command.ArgsOf<In>>,
	) => Stream.Stream<A>,
): LiveMount<Command.ArgsOf<In>, A, Node> =>
	define(
		name,
		options,
		true,
		body,
		Mount.makeStream(name, effectUiOptions(options) as never, body),
	)

/** A mount whose body ends with one result, such as a measurement. */
export const make = <
	const Name extends string,
	const In extends Command.ArgsInput = {},
	A = never,
	Node = unknown,
>(
	name: Name,
	options: Options<In, A, Node>,
	body: (
		node: Node,
		args: Command.ArgsOf<In>,
		changes: Stream.Stream<Command.ArgsOf<In>>,
	) => Effect.Effect<A>,
): LiveMount<Command.ArgsOf<In>, A, Node> =>
	define(
		name,
		options,
		false,
		(node, args, changes) => Stream.fromEffect(body(node, args, changes)),
		Mount.make(name, effectUiOptions(options) as never, body),
	)

/** The mounts one app defines, by name: what a session and a client run. */
export type Registry = ReadonlyMap<string, Definition>

/** Collects mounts by name. Two mounts with one name is a programming error. */
export const registry = (mounts: ReadonlyArray<LiveMount<any, any, any>>): Registry => {
	const byName = new Map<string, Definition>()
	for (const mount of mounts) {
		const definition = mount[TypeId]
		if (byName.has(definition.name)) {
			throw new Error(`LiveMount.registry: two mounts are named ${definition.name}`)
		}
		byName.set(definition.name, definition)
	}
	return byName
}

const TypeId = '~@danielfgray/stompbox/liveview/LiveMount' as const

const define = <Args, A, Node>(
	name: string,
	options: Options<any, A, Node>,
	stream: boolean,
	body: Definition<Args, A, Node>['body'],
	factory: Mount.Factory<Args, A, Node, never>,
): LiveMount<Args, A, Node> =>
	Object.assign(factory, {
		[TypeId]: {
			name,
			// `factory.args` is the Struct Effect UI built from `options.args`.
			args: jsonCodec(factory.args as Schema.Codec<Args, any>),
			result: jsonCodec(options.result),
			stream,
			body,
		},
	})

/**
 * The options Effect UI's `Mount.make` and `Mount.makeStream` take. Their
 * option types are computed from `In`, which TypeScript cannot reduce while
 * `In` is a type parameter, so the callers cast the result to `never`.
 */
const effectUiOptions = <In extends Command.ArgsInput, A, Node>(
	options: Options<In, A, Node>,
) => ({
	...(options.args === undefined ? {} : { args: options.args }),
	...(options.paint === undefined ? {} : { paint: options.paint }),
})

const jsonCodec = <A>(schema: Schema.Codec<A, any>): Codec<A> => {
	const codec = Schema.toCodecJson(schema as Schema.Codec<A, unknown>)
	return {
		encode: Schema.encodeUnknownResult(codec),
		decode: Schema.decodeUnknownResult(codec),
		equals: Schema.toEquivalence(schema),
	}
}
