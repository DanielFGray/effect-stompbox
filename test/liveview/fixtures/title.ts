import { Effect, Schema, Stream } from 'effect'

import { LiveMount } from '../../../src/liveview/mount.ts'

/** A mount the server and the browser bundle both import, as an app's would. */
export const Title = LiveMount.makeStream(
	'Title',
	{ args: { text: Schema.String }, result: Schema.String },
	// The server never runs this; the gateway test finds its text in the bundle.
	() => Stream.fromEffect(Effect.log('title fixture body')).pipe(Stream.drain),
)

export const mounts = LiveMount.registry([Title])
