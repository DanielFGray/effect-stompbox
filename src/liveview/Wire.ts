/**
 * The LiveView wire protocol: ops flow server-to-client, events flow
 * client-to-server.
 *
 * Server-to-client frames are plain TS types: the server builds them and the
 * client trusts its server. Client-to-server messages come from an untrusted
 * browser, so `WireMessage` is a Schema the gateway decodes at the socket; the
 * event payload inside it is decoded again per event family at the dispatch
 * edge (`server/Payload.ts`). See docs/liveview/wire-protocol.md.
 *
 * Ops mirror the subset of `Renderer.Host` methods the kernel calls during a
 * flush. The kernel drains ops at the host's `commit` hook, so one frame
 * carries one batch of Host operations — the batching the spike set out to
 * prove.
 */

import { Schema } from 'effect'

/** JSON-safe values only: the wire cannot carry functions or cycles. */
export type Json =
	| string
	| number
	| boolean
	| null
	| undefined
	| ReadonlyArray<Json>
	| { readonly [key: string]: Json }

export type Op =
	| { readonly op: 'create'; readonly id: number; readonly tag: string }
	| { readonly op: 'createText'; readonly id: number; readonly text: string }
	| { readonly op: 'setText'; readonly id: number; readonly text: string }
	| {
			readonly op: 'setAttr'
			readonly id: number
			readonly name: string
			/** `null` removes the attribute. */
			readonly value: string | null
	  }
	| {
			readonly op: 'setProp'
			readonly id: number
			readonly name: string
			readonly value: Json
	  }
	| {
			readonly op: 'insert'
			readonly parent: number
			readonly id: number
			/** Insert before this node id, or append when `null`. */
			readonly before: number | null
	  }
	| { readonly op: 'remove'; readonly id: number }
	| {
			readonly op: 'events'
			readonly id: number
			/** The element's event options verbatim (JSON-safe subset). */
			readonly eventOptions: Readonly<Record<string, unknown>>
			/** Keys are the event names the client listens for; the value is
			 * whether the client must preventDefault before forwarding. */
			readonly preventDefault: Readonly<Record<string, boolean>>
	  }

export type Frame =
	| {
			readonly type: 'ops'
			readonly seq: number
			readonly ops: ReadonlyArray<Op>
	  }
	/**
	 * The session mounted; ops frames follow. `root` names the container id:
	 * the client adopts its own root element with that id. The container node
	 * itself never travels. `gen` is the server's commit generation when the
	 * ready frame was emitted (0: no commit yet).
	 */
	| {
			readonly type: 'ready'
			readonly seq: number
			readonly root: number
			readonly gen: number
	  }
	/**
	 * The previous tree is dead and has been replaced: the client must drop
	 * its node map, clear the container, and rebuild from the ops that follow.
	 * Node ids never reset — a late event from the dead tree must resolve to
	 * nothing, not to a new node holding an old id.
	 */
	| {
			readonly type: 'reset'
			readonly seq: number
			readonly reason: 'crashed' | 'reconnect'
	  }
	/**
	 * The session exceeded its restart budget; the socket closes next. The
	 * client should show a dead-session message.
	 */
	| { readonly type: 'error'; readonly seq: number; readonly fatal: true }
	/**
	 * This connection was replaced by a newer one on the same session; the
	 * stream ends after this frame.
	 */
	| { readonly type: 'bye'; readonly seq: number; readonly reason: 'replaced' }

/** Client-to-server messages. */
export const WireMessage = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('hello'),
		/**
		 * The page's commit generation at serialization (`window.__lv.gen`,
		 * 0 without SSR). The session compares it with its own generation:
		 * equal means the adopted DOM is current and nothing is sent;
		 * different means the page is stale.
		 */
		gen: Schema.Int,
		/**
		 * The last frame sequence the client applied, for the entity-owned
		 * journal replay on reconnect (0: nothing seen).
		 */
		seq: Schema.Int,
		/**
		 * The display name this connection claims, from the SSR page's
		 * `__lv.user`. The session turns it into the root's props, so a durable
		 * session can be viewed by whoever connects. Not authentication.
		 */
		user: Schema.optionalKey(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('event'),
		/** The node the DOM event fired on, as assigned by the server. */
		target: Schema.Int,
		event: Schema.String,
		/** Decoded per event family at the dispatch edge. */
		payload: Schema.Unknown,
	}),
])
export type WireMessage = typeof WireMessage.Type
