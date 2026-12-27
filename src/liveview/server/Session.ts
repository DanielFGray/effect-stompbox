/**
 * An entity-scoped LiveView session: the host, the mount, the crash-restart
 * budget and the edge-validated event dispatch. The session knows nothing
 * about connections — the entity handler (Entity.ts) decides how
 * frames reach a client; here they only exist as the host's own commit path.
 *
 * Lifetime: the caller's scope. The entity behaviour builds the session in
 * the entity's handler scope and registers `close` as a finalizer, so the
 * entity idling out closes the mount.
 */
import { Cause, Effect, Exit, Layer, Result, Scope } from 'effect'
import * as RateLimiter from 'effect/persistence/RateLimiter'
import type { Component } from 'effect/ui'
import * as Ui from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { Registry } from '../LiveMount.ts'
import {
	makeLiveHost,
	type LiveHost,
	type LiveNode,
	type UnsequencedFrame,
} from './Host.ts'
import { decodePayload } from './Payload.ts'

export type { UnsequencedFrame }

/**
 * A root the LiveView can mount: an html component with no service
 * requirements left. The app provides the component's services with
 * `Component.provide`, so a missing one is a type error at the app. Model,
 * messages, events and props stay the component's own business: the session
 * only forwards DOM events and props to it.
 */
export type LiveComponent = Component.Members<
	string,
	any,
	any,
	any,
	any,
	never,
	Html.Elements,
	any
>

export interface SessionEvent {
	readonly target: number
	readonly event: string
	readonly payload: unknown
}

/** A mount body's result, as the browser sent it. */
export interface SessionResult {
	readonly mid: number
	readonly seq: number
	readonly result: unknown
}

export interface Session {
	readonly host: LiveHost
	/** Edge-validates and dispatches one client event; restarts on root crash. */
	readonly dispatch: (message: SessionEvent) => void
	/** Routes a mount result to its instance, which decodes it. */
	readonly result: (message: SessionResult) => void
	/** Commit generation, for the SSR page's `__lv.gen` and Join matching. */
	readonly generation: () => number
	/** The current tree, for the serializer and the journal snapshot. */
	readonly roots: () => ReadonlyArray<LiveNode>
	/** `[node id, preventDefault record]` for the page's `__lv.events`. */
	readonly eventsTable: () => ReadonlyArray<
		readonly [number, Readonly<Record<string, boolean>>]
	>
	/** Resolves on the first committed frame, for the SSR paint wait. */
	readonly firstFrame: Promise<void>
	/**
	 * Observes every frame the session emits, before sequencing: the entity
	 * behaviour numbers them into the journal and the live queue.
	 */
	readonly setOnFrame: (fn: (frame: UnsequencedFrame) => void) => void
	/** Called when the restart budget is exhausted; the entity ends the session. */
	readonly setOnFatal: (fn: () => void) => void
	/**
	 * Gives the mounted root new props without remounting: per-connection values
	 * (identity) reach the component here, and the resulting ops commit through
	 * the normal frame path. A no-op before the mount exists or after a crash.
	 */
	readonly setProps: (props: unknown) => void
	/** Interrupts the mount fiber: the tree, its queries and Layers unwind. */
	readonly close: Effect.Effect<void>
}

/**
 * Mounts a LiveView component with no transport: the session `Gateway.layer`
 * runs per connection, and a headless test harness. Frames reach `setOnFrame`;
 * events enter through `dispatch`. The mount lives until `close` or the end of
 * the caller's scope.
 */
export const makeSession = (options: {
	readonly component: LiveComponent
	readonly props: unknown
	/** Mount-level services, such as `Renderer.slowPhases`. */
	readonly layer?: Layer.Layer<never> | undefined
	/** The mounts the component may use; a mount not listed is a defect. */
	readonly mounts?: Registry | undefined
}) =>
	Effect.gen(function* () {
		// Callbacks from the host and the crash check run outside any fiber;
		// they run their effects with the services of the session's builder.
		const context = yield* Effect.context()
		const runFork = Effect.runForkWith(context)
		// Frames flow to the session's own emit; the entity behaviour wraps it
		// (sequence numbers, journal, live queue) — the session is wireless.
		let onFrame: ((frame: UnsequencedFrame) => void) | undefined
		// Resolves on the first committed frame, so an SSR paint knows the mount
		// has rendered.
		let firstFrameResolve: (() => void) | undefined
		const firstFrame = new Promise<void>((resolve) => {
			firstFrameResolve = resolve
		})
		const emit = (frame: UnsequencedFrame): void => {
			firstFrameResolve?.()
			firstFrameResolve = undefined
			onFrame?.(frame)
		}
		const host = makeLiveHost((frame) => emit(frame), options.mounts)
		const htmlHost = Layer.succeed(Html.Host, Html.Host.of(host.htmlHost))

		// The restart budget: three crashes per sixty-second window, then fatal.
		// Effect's RateLimiter owns the window; the limiter is per session, so
		// the fixed-window counter survives restarts and dies with the session.
		const limiter = yield* Effect.provide(RateLimiter.make, RateLimiter.layerStoreMemory)
		let onFatal: (() => void) | undefined
		const fatal = (): void => {
			emit({ type: 'error', fatal: true })
			onFatal?.()
			if (currentScope !== undefined) {
				runFork(Scope.close(currentScope, Exit.void))
			}
		}

		let currentScope: Scope.Closeable | undefined
		// Captured for the crash check below; the mount fiber never completes.
		let root: Ui.Renderer.Root<any, any, any> | undefined
		// Props outlive a mount: identity set over a connection must survive a
		// crash restart, and a set before the mount exists must land with it.
		let currentProps: unknown = options.props
		let propsPending = false

		const mount = Effect.gen(function* () {
			const nextScope = yield* Scope.make()
			currentScope = nextScope
			const task = Effect.gen(function* () {
				root = yield* Ui.Renderer.mount(
					options.component,
					// The props boundary: props reach the session as unknown (from
					// the app and from `identify`), and the component owns their shape.
					currentProps as never,
					host.container,
				).pipe(
					Effect.provide(
						Layer.mergeAll(
							Ui.Renderer.layer(host.host),
							htmlHost,
							options.layer ?? Layer.empty,
						),
					),
				)
				if (propsPending) {
					propsPending = false
					root.setProps(currentProps)
				}
				// Hold the mount's Scope open until the session closes.
				return yield* Effect.never
			}).pipe(
				// A detached fiber's defect would vanish; log it. An interrupt is
				// the normal end of a mount (session close or restart).
				Effect.onExit((exit) =>
					Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)
						? Effect.void
						: Effect.logError('mount fiber exited:', exit.cause),
				),
				Effect.scoped,
			)
			yield* Effect.forkIn(task, nextScope)
		})

		yield* mount

		const restart = (): void => {
			runFork(
				Effect.matchEffect(
					limiter.consume({
						window: '60 seconds',
						limit: 3,
						key: 'crash',
						onExceeded: 'fail',
					}),
					{
						onSuccess: () =>
							Effect.gen(function* () {
								// The old ids leave the map; the counter keeps climbing, so
								// a late event from the dead tree resolves to nothing.
								host.dropTree()
								root = undefined
								emit({ type: 'reset', reason: 'crashed' })
								if (currentScope !== undefined) {
									yield* Scope.close(currentScope, Exit.void)
								}
								yield* mount
							}),
						onFailure: () => Effect.sync(fatal),
					},
				).pipe(Effect.tapCause((cause) => Effect.logError('restart failed', cause))),
			)
		}

		return {
			host,
			dispatch: (message: SessionEvent) => {
				// The client is untrusted, and a payload with the wrong shape otherwise
				// reaches a handler that reads an absent field and silently does
				// nothing (or throws and kills the root). Reject it at the edge.
				const decoded = decodePayload(message.event, message.payload)
				if (Result.isFailure(decoded)) {
					runFork(Effect.logWarning(`rejected ${message.event} payload`, decoded.failure))
					return
				}
				host.dispatchAt(message.target, message.event, decoded.success)
				// A root-level handler failure leaves the tree dead and the mount
				// fallback unrendered; Root.model() is `undefined` after a crash.
				// Restart the mount on the same host instead of leaving a zombie.
				if (root !== undefined && root.model() === undefined) {
					restart()
				}
			},
			result: (message: SessionResult) => {
				const routing = host.mounts.result(message.mid, message.seq, message.result)
				if (routing !== 'queued') {
					runFork(
						Effect.logWarning(
							`dropped mount result ${message.mid}/${message.seq}: ${routing}`,
						),
					)
				}
			},
			generation: () => host.generation(),
			roots: () => host.roots,
			eventsTable: () => host.eventsTable(),
			setOnFrame: (fn: (frame: UnsequencedFrame) => void) => {
				onFrame = fn
			},
			firstFrame,
			setOnFatal: (fn: () => void) => {
				onFatal = fn
			},
			setProps: (props: unknown) => {
				currentProps = props
				if (root === undefined) propsPending = true
				else root.setProps(props)
			},
			close: Effect.suspend(() =>
				currentScope === undefined ? Effect.void : Scope.close(currentScope, Exit.void),
			),
		} satisfies Session
	})
